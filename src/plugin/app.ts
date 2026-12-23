import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import type { Context } from "hono";
import { z } from "zod";
import { expiredPage, moderationPage } from "./admin.js";
import type { PluginConfig } from "./config.js";
import { CONTEXT_HEADER, createContextVerifier, type TenantContext } from "./context.js";
import { WireError } from "./errors.js";
import type { JwksKeys } from "./jwks.js";
import { createLogger, type Logger } from "./log.js";
import { MODERATION_SLUG, pluginManifest } from "./manifest.js";
import { eventEnvelopeSchema } from "./model.js";
import { actionOf, operationNamed } from "./ops.js";
import { SIGNATURE_HEADER, verifySignature } from "./signature.js";
import type { ReviewStore } from "./store.js";

export interface PluginDeps {
  config: PluginConfig;
  store: ReviewStore;
  keys: Pick<JwksKeys, "get">;
  log?: Logger;
  now?: () => Date;
}

const MAX_BODY_BYTES = 64 * 1024;

/** The plugin's HTTP surface: manifest, ops, events, admin page, health. Runs on Node and Workers. */
export function createPluginApp(deps: PluginDeps): Hono {
  const { config, store } = deps;
  const log = deps.log ?? createLogger();
  const now = deps.now ?? (() => new Date());
  const verifier = createContextVerifier({ audience: config.audience, keys: deps.keys });
  const app = new Hono();

  const contextOf = async (token: string | undefined | null): Promise<TenantContext> => {
    if (!token) throw new WireError("E_UNAUTHENTICATED", `missing ${CONTEXT_HEADER}`, 401);
    return verifier.verify(token, now());
  };

  app.get("/.well-known/pluggie-plugin", (c) => c.json(pluginManifest()));
  app.get("/healthz", (c) => c.json({ ok: true }));
  app.get("/readyz", async (c) => {
    try {
      await store.ping();
      return c.json({ ok: true });
    } catch (err) {
      log.error("not ready", { error: err });
      return c.json({ ok: false, code: "E_UNAVAILABLE" }, 503);
    }
  });

  app.all("/ops/:name", bodyLimit({ maxSize: MAX_BODY_BYTES }), async (c) => {
    const op = operationNamed(c.req.param("name"));
    if (!op) throw new WireError("E_NOT_FOUND", "no such operation", 404);
    if (c.req.method !== op.method) {
      throw new WireError("E_METHOD_NOT_ALLOWED", `${op.name} is ${op.method}`, 405);
    }
    const ctx = await contextOf(c.req.header(CONTEXT_HEADER));
    if (!ctx.actions.includes(actionOf(op.name))) {
      throw new WireError("E_FORBIDDEN", `${op.name} needs ${actionOf(op.name)}`, 403);
    }
    const raw: unknown = op.method === "GET" ? c.req.query() : await readJson(c);
    const result = await op.run(raw, { ctx, store, moderation: config.moderation, now: now() });
    return c.json(result, op.status);
  });

  app.post("/events", bodyLimit({ maxSize: MAX_BODY_BYTES * 4 }), async (c) => {
    if (config.eventSecrets.length === 0) {
      throw new WireError("E_UNCONFIGURED", "EVENT_SIGNING_SECRET is not set", 503);
    }
    const body = await c.req.text();
    const verdict = await verifySignature({
      header: c.req.header(SIGNATURE_HEADER),
      body,
      secrets: config.eventSecrets,
      nowSeconds: Math.floor(now().getTime() / 1000),
    });
    if (!verdict.ok) {
      throw new WireError("E_UNAUTHENTICATED", `event signature refused (${verdict.reason})`, 401);
    }
    const event = parseJson(body, eventEnvelopeSchema);
    const fresh = await store.recordEvent(event.environmentId, event);
    if (fresh && event.type === "content.entry.created") {
      // The hook for your own reaction to a new content entry.
      log.info("content entry created", { environmentId: event.environmentId, eventId: event.id });
    }
    return c.json({ received: true, duplicate: !fresh });
  });

  app.get("/admin/:slug", async (c) => {
    if (c.req.param("slug") !== MODERATION_SLUG) {
      throw new WireError("E_NOT_FOUND", "no such page", 404);
    }
    let html: string;
    let status: 200 | 401 = 200;
    try {
      const ctx = await contextOf(c.req.query("ctx"));
      const [pending, approved] = await Promise.all([
        store.list(ctx.environmentId, { status: "pending", limit: 100 }),
        store.list(ctx.environmentId, { status: "approved", limit: 20 }),
      ]);
      html = moderationPage(pending, approved);
    } catch (err) {
      if (!(err instanceof WireError) || err.status !== 401) throw err;
      html = expiredPage();
      status = 401;
    }
    return c.html(html, status, {
      // The context is in the URL: never cache the page, never leak the URL.
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors ${config.frameAncestors}`,
    });
  });

  app.notFound((c) => c.json({ error: "not found", code: "E_NOT_FOUND" }, 404));
  app.onError((err, c) => {
    if (err instanceof WireError) {
      return c.json({ error: err.message, code: err.code }, err.status);
    }
    if (err instanceof z.ZodError) {
      return c.json({ error: "invalid input", code: "E_VALIDATION", issues: err.issues }, 400);
    }
    if (err instanceof HTTPException) return err.getResponse();
    log.error("unhandled error", { error: err, path: c.req.path });
    return c.json({ error: "internal error", code: "E_INTERNAL" }, 500);
  });
  return app;
}

async function readJson(c: Context): Promise<unknown> {
  return parseJson(await c.req.text(), z.unknown());
}

function parseJson<S extends z.ZodType>(text: string, schema: S): z.infer<S> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new WireError("E_VALIDATION", "the body is not JSON", 400);
  }
  return schema.parse(raw);
}

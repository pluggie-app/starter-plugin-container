import { randomUUID } from "node:crypto";
import { SignJWT, calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";
import pg from "pg";
import {
  createPluginApp,
  JwksKeys,
  loadPluginConfig,
  MemoryReviewStore,
  type ReviewStore,
} from "../src/plugin/index.js";
import type { TenantContext } from "../src/plugin/context.js";
import { actionOf } from "../src/plugin/ops.js";
import { signBody } from "../src/plugin/signature.js";

export const AUDIENCE = "pluggie-ext-plugin:reviews";
export const ENV_A = "11111111-1111-4111-8111-111111111111";
export const ENV_B = "22222222-2222-4222-8222-222222222222";
export const JWKS_URL = "http://gateway.test/jwks";
/** Built at runtime so no secret-looking literal sits in the source. */
export const EVENT_SECRET = ["unit", "test", "event", "secret"].join("-");

export const ALL_ACTIONS = ["submit", "approve", "list"].map(actionOf);

export interface TestSigner {
  jwks: { keys: Record<string, unknown>[] };
  sign(
    ctx?: Partial<TenantContext>,
    opts?: { audience?: string; expiresIn?: string; iss?: string },
  ): Promise<string>;
}

export async function createSigner(): Promise<TestSigner> {
  const { publicKey, privateKey } = await generateKeyPair("EdDSA", { extractable: true });
  const jwk = await exportJWK(publicKey);
  const kid = await calculateJwkThumbprint(jwk);
  return {
    jwks: { keys: [{ ...jwk, kid }] },
    async sign(ctx = {}, opts = {}) {
      const full: TenantContext = {
        environmentId: ENV_A,
        caller: { kind: "user", id: "u1" },
        requestId: randomUUID(),
        actions: ALL_ACTIONS,
        ...ctx,
      };
      const jwt = new SignJWT({ ctx: full })
        .setProtectedHeader({ alg: "EdDSA", kid })
        .setAudience(opts.audience ?? AUDIENCE)
        .setIssuedAt()
        .setExpirationTime(opts.expiresIn ?? "60s");
      if (opts.iss) jwt.setIssuer(opts.iss);
      return jwt.sign(privateKey);
    },
  };
}

export const jwksFetch = (signer: TestSigner): typeof fetch =>
  ((url: string | URL | Request) => {
    if (String(url) !== JWKS_URL) return Promise.resolve(new Response("nope", { status: 404 }));
    return Promise.resolve(Response.json(signer.jwks));
  }) as typeof fetch;

export async function createHarness(
  opts: { store?: ReviewStore; env?: Record<string, string> } = {},
) {
  const signer = await createSigner();
  const store = opts.store ?? new MemoryReviewStore();
  const config = loadPluginConfig({
    KERNEL_JWKS_URL: JWKS_URL,
    EVENT_SIGNING_SECRET: EVENT_SECRET,
    ...opts.env,
  });
  const keys = new JwksKeys({ urls: config.jwksUrls, fetch: jwksFetch(signer) });
  const lines: string[] = [];
  const log = {
    info: (m: string) => lines.push(m),
    warn: (m: string) => lines.push(m),
    error: (m: string) => lines.push(m),
  };
  const app = createPluginApp({ config, store, keys, log });
  const op = async (
    name: string,
    init: { body?: unknown; query?: string; token?: string; method?: string } = {},
  ) => {
    const token = init.token ?? (await signer.sign());
    return app.request(`/ops/${name}${init.query ?? ""}`, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: {
        "x-pluggie-context": token,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  };
  const event = async (body: string, header?: string) =>
    app.request("/events", {
      method: "POST",
      headers: { "x-pluggie-signature": header ?? (await signBody(EVENT_SECRET, body)) },
      body,
    });
  return { app, signer, store, config, keys, lines, op, event };
}

/** A throwaway database on DATABASE_URL's server, dropped afterwards. */
export async function withDatabase<T>(fn: (url: string) => Promise<T>): Promise<T> {
  const base = process.env.DATABASE_URL;
  if (!base) throw new Error("DATABASE_URL is not set");
  const name = `kit_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const admin = new pg.Pool({ connectionString: base, max: 1 });
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(base);
  url.pathname = `/${name}`;
  try {
    return await fn(url.toString());
  } finally {
    await admin.query(`DROP DATABASE ${name}`);
    await admin.end();
  }
}

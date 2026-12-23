import { describe, expect, it } from "vitest";
import { installRequest, nextSteps } from "../scripts/install.js";
import { loadPluginConfig } from "../src/plugin/config.js";
import { JwksKeys } from "../src/plugin/jwks.js";
import { createLogger } from "../src/plugin/log.js";
import { signBody, verifySignature } from "../src/plugin/signature.js";
import { createSigner, EVENT_SECRET } from "./support.js";

describe("signature", () => {
  it("round-trips, supports rotation, and refuses stale, wrong and malformed", async () => {
    const header = await signBody(EVENT_SECRET, "{}", 1000);
    const ok = { header, body: "{}", nowSeconds: 1000 };
    expect(await verifySignature({ ...ok, secrets: [EVENT_SECRET] })).toEqual({
      ok: true,
      t: 1000,
    });
    expect((await verifySignature({ ...ok, secrets: ["x".repeat(20), EVENT_SECRET] })).ok).toBe(
      true,
    );
    expect(await verifySignature({ ...ok, secrets: ["y".repeat(20)] })).toEqual({
      ok: false,
      reason: "mismatch",
    });
    expect(await verifySignature({ ...ok, secrets: [EVENT_SECRET], nowSeconds: 5000 })).toEqual({
      ok: false,
      reason: "stale",
    });
    expect(await verifySignature({ ...ok, header: null, secrets: [EVENT_SECRET] })).toEqual({
      ok: false,
      reason: "malformed",
    });
    expect((await verifySignature({ ...ok, body: "{ }", secrets: [EVENT_SECRET] })).ok).toBe(false);
    await expect(verifySignature({ ...ok, secrets: [] })).rejects.toThrow("at least one secret");
  });
});

describe("JwksKeys", () => {
  it("refetches an unknown kid at most once per cooldown", async () => {
    const signer = await createSigner();
    let calls = 0;
    let now = 0;
    const keys = new JwksKeys({
      urls: ["http://gw.test/jwks"],
      clock: () => now,
      fetch: (() => {
        calls += 1;
        return Promise.resolve(Response.json(signer.jwks));
      }) as typeof fetch,
    });
    const kid = String(signer.jwks.keys[0]?.kid);
    expect(await keys.get("unknown")).toBeUndefined();
    expect(await keys.get("unknown")).toBeUndefined();
    expect(calls).toBe(1);
    now = 10_001;
    expect(await keys.get("unknown")).toBeUndefined();
    expect(calls).toBe(2);
    expect(await keys.get(kid)).toBeDefined();
    expect(keys.size).toBe(1);
  });

  it("keeps its keys when the gateway stops answering, and says why", async () => {
    const signer = await createSigner();
    let up = true;
    const keys = new JwksKeys({
      urls: ["http://gw.test/jwks"],
      fetch: (() =>
        Promise.resolve(
          up ? Response.json(signer.jwks) : new Response("x", { status: 500 }),
        )) as typeof fetch,
    });
    await keys.refresh();
    up = false;
    await keys.refresh();
    expect(keys.size).toBe(1);
    expect(keys.error).toContain("500");
  });
});

describe("config", () => {
  it("fills defaults and lists every bad key", () => {
    const c = loadPluginConfig({ KERNEL_JWKS_URL: "http://gw/jwks" });
    expect(c).toMatchObject({
      audience: "pluggie-ext-plugin:reviews",
      eventSecrets: [],
      moderation: true,
    });
    expect(() =>
      loadPluginConfig({
        KERNEL_JWKS_URL: "nope",
        EVENT_SIGNING_SECRET: "short",
        EXTERNAL_AUDIENCE: "x",
      }),
    ).toThrow(/KERNEL_JWKS_URL[\s\S]*EXTERNAL_AUDIENCE[\s\S]*EVENT_SIGNING_SECRET/);
  });
});

describe("log", () => {
  it("writes one JSON line", () => {
    const lines: string[] = [];
    createLogger((l) => lines.push(l)).info("hello", { a: 1 });
    expect(JSON.parse(lines[0] ?? "")).toMatchObject({ level: "info", msg: "hello", a: 1 });
  });
});

describe("install script", () => {
  const env = {
    PLUGGIE_API_URL: "http://localhost:3300/",
    PLUGGIE_MANAGEMENT_TOKEN: ["not", "a", "token"].join("-"),
    PLUGGIE_APP_ID: "app 1",
    PLUGGIE_ENVIRONMENT: "dev",
    PLUGIN_URL: "http://host.docker.internal:3000/",
  };

  it("builds the plugins.install request", () => {
    const r = installRequest(env);
    expect(r.url).toBe("http://localhost:3300/api/manage/v1/apps/app%201/environments/dev/plugins");
    expect(JSON.parse(r.body)).toEqual({ endpoint: "http://host.docker.internal:3000" });
    expect(r.headers.authorization).toBe(`Bearer ${env.PLUGGIE_MANAGEMENT_TOKEN}`);
    expect(() => installRequest({})).toThrow(/PLUGGIE_API_URL/);
  });

  it("prints how to enable without the token", () => {
    const r = installRequest(env);
    const text = nextSteps(r.pluginsUrl, {
      id: "reviews",
      version: "0.1.0",
      grants: ["notify:Send"],
      services: [{ id: "content" }, { id: "notify", optional: true }],
    });
    expect(text).toContain('"approveGrants":["notify:Send"]');
    expect(text).toContain("content");
    expect(text).toContain("/plugins/reviews/events-secret");
    expect(text).not.toContain(env.PLUGGIE_MANAGEMENT_TOKEN);
  });
});

import { describe, expect, it } from "vitest";
import { actionOf } from "../src/plugin/ops.js";
import { pluginManifest } from "../src/plugin/manifest.js";
import { ENV_A, ENV_B, EVENT_SECRET, createHarness } from "./support.js";

const review = { subject: "sku-1", rating: 5, body: "Great <b>stuff</b>" };

describe("manifest", () => {
  it("serves the manifest unauthenticated, with one path per op", async () => {
    const { app } = await createHarness();
    const res = await app.request("/.well-known/pluggie-plugin");
    expect(res.status).toBe(200);
    const m = (await res.json()) as ReturnType<typeof pluginManifest>;
    expect(m.id).toBe("reviews");
    expect(m.runtime.ops.map((o) => [o.name, o.path, o.effect])).toEqual([
      ["submit", "/ops/submit", "change"],
      ["approve", "/ops/approve", "change"],
      ["list", "/ops/list", "read"],
    ]);
    expect(m.runtime.events).toEqual([{ type: "content.entry.created" }]);
  });

  it("names the action of an op as the gateway stamps it", () => {
    expect(actionOf("submit")).toBe("plugin-reviews:Submit");
  });
});

describe("ops", () => {
  it("submits into moderation, approves, and lists", async () => {
    const h = await createHarness();
    const submitted = await h.op("submit", { body: review });
    expect(submitted.status).toBe(201);
    const created = (await submitted.json()) as { id: string; status: string; author: string };
    expect(created).toMatchObject({ status: "pending", author: "u1" });

    const pending = (await (await h.op("list", { query: "?status=pending" })).json()) as {
      reviews: unknown[];
    };
    expect(pending.reviews).toHaveLength(1);

    const approved = await h.op("approve", { body: { id: created.id } });
    expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({ status: "approved" });
    const again = (await (await h.op("approve", { body: { id: created.id } })).json()) as {
      approvedAt: string;
    };
    expect(again.approvedAt).toBeTruthy();
  });

  it("publishes at once when moderation is off", async () => {
    const h = await createHarness({ env: { REVIEWS_MODERATION: "off" } });
    const res = await h.op("submit", { body: review });
    expect(await res.json()).toMatchObject({ status: "approved" });
  });

  it("scopes every read and write by environment", async () => {
    const h = await createHarness();
    const created = (await (await h.op("submit", { body: review })).json()) as { id: string };
    const other = await h.signer.sign({ environmentId: ENV_B });
    const list = (await (await h.op("list", { token: other })).json()) as { reviews: unknown[] };
    expect(list.reviews).toEqual([]);
    const approve = await h.op("approve", { token: other, body: { id: created.id } });
    expect(approve.status).toBe(404);
    expect(await approve.json()).toMatchObject({ code: "E_NOT_FOUND" });
    const own = (await (await h.op("list")).json()) as { reviews: unknown[] };
    expect(own.reviews).toHaveLength(1);
    expect(ENV_A).not.toBe(ENV_B);
  });

  it("refuses invalid input, a wrong method and an unknown op", async () => {
    const h = await createHarness();
    const bad = await h.op("submit", { body: { ...review, rating: 9 } });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: "E_VALIDATION" });
    const notJson = await h.app.request("/ops/submit", {
      method: "POST",
      headers: { "x-pluggie-context": await h.signer.sign() },
      body: "{nope",
    });
    expect(notJson.status).toBe(400);
    expect((await h.op("submit", { method: "GET" })).status).toBe(405);
    expect((await h.op("nope")).status).toBe(404);
  });

  it("refuses an oversized body", async () => {
    const h = await createHarness();
    const res = await h.op("submit", { body: { ...review, body: "x".repeat(70_000) } });
    expect(res.status).toBe(413);
  });
});

describe("signed context", () => {
  it("refuses a missing, wrong-audience, expired, tampered and issuer-bearing context", async () => {
    const h = await createHarness();
    const noHeader = await h.app.request("/ops/list");
    expect(noHeader.status).toBe(401);
    for (const token of [
      await h.signer.sign({}, { audience: "pluggie-ext-plugin:other" }),
      await h.signer.sign({}, { expiresIn: "-10s" }),
      await h.signer.sign({}, { iss: "someone" }),
      `${await h.signer.sign()}x`,
    ]) {
      const res = await h.op("list", { token });
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ code: "E_UNAUTHENTICATED" });
    }
  });

  it("refuses a context without the op's action, so a framed page cannot run ops", async () => {
    const h = await createHarness();
    const token = await h.signer.sign({ actions: [] });
    const res = await h.op("submit", { token, body: review });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "E_FORBIDDEN" });
    const onlyList = await h.signer.sign({ actions: [actionOf("list")] });
    expect((await h.op("approve", { token: onlyList, body: { id: ENV_A } })).status).toBe(403);
    expect((await h.op("list", { token: onlyList })).status).toBe(200);
  });
});

describe("events", () => {
  const envelope = (id: string) =>
    JSON.stringify({
      id,
      type: "content.entry.created",
      occurredAt: "2026-01-01T00:00:00Z",
      environmentId: ENV_A,
      data: {},
    });

  it("accepts a signed event once and flags a redelivery", async () => {
    const h = await createHarness();
    const first = await h.event(envelope("evt-1"));
    expect(await first.json()).toEqual({ received: true, duplicate: false });
    expect(h.lines).toContain("content entry created");
    const second = await h.event(envelope("evt-1"));
    expect(await second.json()).toEqual({ received: true, duplicate: true });
  });

  it("refuses a wrong secret, a bad header, a stale timestamp and a non-envelope", async () => {
    const h = await createHarness();
    const { signBody } = await import("../src/plugin/signature.js");
    const body = envelope("evt-2");
    const wrong = await signBody(["other", "secret", "value", "here"].join("-"), body);
    expect((await h.event(body, wrong)).status).toBe(401);
    expect((await h.event(body, "garbage")).status).toBe(401);
    const stale = await signBody(EVENT_SECRET, body, Math.floor(Date.now() / 1000) - 3600);
    expect((await h.event(body, stale)).status).toBe(401);
    expect((await h.event("{}")).status).toBe(400);
    expect((await h.event("nope")).status).toBe(400);
  });

  it("answers 503 until a signing secret is configured", async () => {
    const h = await createHarness({ env: { EVENT_SIGNING_SECRET: "" } });
    const res = await h.event(envelope("evt-3"), "t=1,v1=00");
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: "E_UNCONFIGURED" });
  });
});

describe("admin page", () => {
  it("renders reviews escaped, never cached, framable", async () => {
    const h = await createHarness();
    await h.op("submit", { body: review });
    const ctx = await h.signer.sign({ actions: [] });
    const res = await h.app.request(`/admin/moderation?ctx=${ctx}`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Great &lt;b&gt;stuff&lt;/b&gt;");
    expect(html).not.toContain("<b>stuff</b>");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("x-frame-options")).toBeNull();
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors");
  });

  it("shows empty states, a re-open hint for a bad context, and 404 for another page", async () => {
    const h = await createHarness();
    const ctx = await h.signer.sign();
    expect(await (await h.app.request(`/admin/moderation?ctx=${ctx}`)).text()).toContain(
      "Nothing is waiting.",
    );
    const bad = await h.app.request("/admin/moderation?ctx=nope");
    expect(bad.status).toBe(401);
    expect(await bad.text()).toContain("Open it again");
    expect((await h.app.request("/admin/moderation")).status).toBe(401);
    expect((await h.app.request(`/admin/other?ctx=${ctx}`)).status).toBe(404);
  });
});

describe("health", () => {
  it("answers healthz and readyz, and 503 when the store is down", async () => {
    const h = await createHarness();
    expect((await h.app.request("/healthz")).status).toBe(200);
    expect((await h.app.request("/readyz")).status).toBe(200);
    h.store.ping = () => Promise.reject(new Error("down"));
    expect((await h.app.request("/readyz")).status).toBe(503);
    expect((await h.app.request("/nothing")).status).toBe(404);
  });
});

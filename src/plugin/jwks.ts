import { importJWK } from "jose";
import { z } from "zod";
import { errorMessage } from "./errors.js";

type PublicKey = Awaited<ReturnType<typeof importJWK>>;

export const DEFAULT_COOLDOWN_MS = 10_000;

const jwksSchema = z.object({
  keys: z
    .array(
      z.object({
        kty: z.literal("OKP"),
        crv: z.literal("Ed25519"),
        x: z.string().min(1),
        kid: z.string().min(1),
      }),
    )
    .min(1),
});

export interface JwksKeysOptions {
  urls: readonly string[];
  fetch?: typeof fetch;
  clock?: () => number;
  cooldownMs?: number;
  timeoutMs?: number;
}

/**
 * Pluggie's public keys for external verifiers: fetched on first use, and again when a token
 * names an unknown kid, at most once per cooldown so bad tokens cannot flood the gateway.
 */
export class JwksKeys {
  private keys = new Map<string, PublicKey>();
  private fetchedAt: number | undefined;
  private inflight: Promise<void> | undefined;
  private lastError = "";

  constructor(private readonly opts: JwksKeysOptions) {}

  get size(): number {
    return this.keys.size;
  }

  get error(): string {
    return this.lastError;
  }

  /** Replaces the cached keys with what the gateway publishes now; keeps them if none answers. */
  refresh(): Promise<void> {
    this.inflight ??= this.load().finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  private async fetchOne(url: string): Promise<z.infer<typeof jwksSchema>> {
    const res = await (this.opts.fetch ?? fetch)(url, {
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 5_000),
    });
    if (!res.ok) throw new Error(`${url} answered ${res.status}`);
    const parsed = jwksSchema.safeParse(await res.json());
    if (!parsed.success) throw new Error(`${url} did not answer a JWKS`);
    return parsed.data;
  }

  private async load(): Promise<void> {
    const results = await Promise.allSettled(this.opts.urls.map((u) => this.fetchOne(u)));
    const next = new Map<string, PublicKey>();
    const errors: string[] = [];
    for (const r of results) {
      if (r.status === "rejected") {
        errors.push(errorMessage(r.reason));
        continue;
      }
      for (const jwk of r.value.keys) next.set(jwk.kid, await importJWK(jwk, "EdDSA"));
    }
    this.fetchedAt = (this.opts.clock ?? Date.now)();
    this.lastError = errors.join("; ");
    if (next.size > 0) this.keys = next;
  }

  async get(kid: string): Promise<PublicKey | undefined> {
    const known = this.keys.get(kid);
    if (known) return known;
    const cooldown = this.opts.cooldownMs ?? DEFAULT_COOLDOWN_MS;
    if (
      this.fetchedAt !== undefined &&
      (this.opts.clock ?? Date.now)() - this.fetchedAt < cooldown
    ) {
      return undefined;
    }
    await this.refresh();
    return this.keys.get(kid);
  }
}

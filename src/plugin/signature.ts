export const SIGNATURE_HEADER = "x-pluggie-signature";
export const DEFAULT_TOLERANCE_SECONDS = 300;

const encoder = new TextEncoder();

const hmacKey = (secret: string, usages: ("sign" | "verify")[]) =>
  crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    usages,
  );

const toHex = (bytes: ArrayBuffer): string =>
  Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");

const fromHex = (hex: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16));

/** `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>`, the header Pluggie Webhooks sends. */
export async function signBody(secret: string, body: string, nowSeconds?: number): Promise<string> {
  const t = nowSeconds ?? Math.floor(Date.now() / 1000);
  const mac = await crypto.subtle.sign(
    "HMAC",
    await hmacKey(secret, ["sign"]),
    encoder.encode(`${t}.${body}`),
  );
  return `t=${t},v1=${toHex(mac)}`;
}

export type VerifyResult =
  { ok: true; t: number } | { ok: false; reason: "malformed" | "stale" | "mismatch" };

function parseHeader(header: string): { t: number; signatures: string[] } | undefined {
  let t: number | undefined;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === "t" && /^\d{1,12}$/.test(value)) t = Number(value);
    else if (key === "v1" && /^[0-9a-f]{64}$/.test(value)) signatures.push(value);
  }
  return t === undefined || signatures.length === 0 ? undefined : { t, signatures };
}

/**
 * Checks the header over the raw body against any of `secrets` (rotation), within the tolerance.
 * The comparison is `crypto.subtle.verify`, which is constant time.
 */
export async function verifySignature(opts: {
  header: string | null | undefined;
  body: string;
  secrets: readonly string[];
  nowSeconds?: number;
  toleranceSeconds?: number;
}): Promise<VerifyResult> {
  if (opts.secrets.length === 0) throw new Error("verifySignature needs at least one secret");
  const parsed = opts.header ? parseHeader(opts.header) : undefined;
  if (!parsed) return { ok: false, reason: "malformed" };
  const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - parsed.t) > (opts.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS)) {
    return { ok: false, reason: "stale" };
  }
  const data = encoder.encode(`${parsed.t}.${opts.body}`);
  for (const secret of opts.secrets) {
    const key = await hmacKey(secret, ["verify"]);
    for (const signature of parsed.signatures) {
      if (await crypto.subtle.verify("HMAC", key, fromHex(signature), data)) {
        return { ok: true, t: parsed.t };
      }
    }
  }
  return { ok: false, reason: "mismatch" };
}

import { jwtVerify } from "jose";
import { z } from "zod";
import { WireError } from "./errors.js";
import type { JwksKeys } from "./jwks.js";

/** The header the gateway sends the signed tenant context in (60 s, EdDSA). */
export const CONTEXT_HEADER = "x-pluggie-context";

/** What the gateway decided about one call. Only a signed context carries it. */
export const tenantContextSchema = z.object({
  environmentId: z.uuid(),
  workspaceId: z.string().min(1).optional(),
  caller: z.object({ kind: z.enum(["user", "token", "service"]), id: z.string().min(1) }),
  requestId: z.string().min(1),
  actions: z.array(z.string()),
  narrowed: z.boolean().optional(),
  features: z.array(z.string()).optional(),
  limits: z.record(z.string(), z.number().int().nonnegative()).optional(),
  subject: z.string().min(1).optional(),
  credential: z
    .object({
      grants: z.array(z.string().min(1)).max(64),
      expiresAt: z.number().int().positive().optional(),
    })
    .optional(),
  deadline: z.number().int().positive().optional(),
});
export type TenantContext = z.infer<typeof tenantContextSchema>;

export interface ContextVerifier {
  /** The context a token carries; throws 401 `E_UNAUTHENTICATED` for anything else. */
  verify(token: string, now?: Date): Promise<TenantContext>;
}

/**
 * Accepts only what Pluggie signed for this plugin: EdDSA (whatever the header says), the
 * configured audience, unexpired, and with no `iss` (a token a service signed is not the gateway's).
 */
export function createContextVerifier(opts: {
  audience: string;
  keys: Pick<JwksKeys, "get">;
}): ContextVerifier {
  return {
    async verify(token, now = new Date()) {
      try {
        const { payload } = await jwtVerify(
          token,
          async (header) => {
            if (typeof header.kid !== "string") throw new Error("token has no kid");
            const key = await opts.keys.get(header.kid);
            if (!key) throw new Error("token is signed by an unknown key");
            return key;
          },
          { audience: opts.audience, algorithms: ["EdDSA"], currentDate: now },
        );
        if (payload.iss !== undefined) throw new Error("token names an issuer");
        return tenantContextSchema.parse(payload.ctx);
      } catch (cause) {
        throw new WireError("E_UNAUTHENTICATED", "invalid signed context", 401, { cause });
      }
    },
  };
}

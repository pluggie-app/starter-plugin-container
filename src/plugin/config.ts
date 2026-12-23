import { z } from "zod";
import { PLUGIN_ID } from "./model.js";

/** The audience the gateway signs this plugin's ops and admin pages for. */
export const audienceOf = (pluginId: string): string => `pluggie-ext-plugin:${pluginId}`;

const list = (raw: string): string[] =>
  raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");

/** What the plugin reads from its environment; the container's process env and a Worker's bindings alike. */
export const pluginEnvSchema = z.object({
  /** The gateway's public keys for external verifiers, comma separated. */
  KERNEL_JWKS_URL: z
    .string()
    .transform(list)
    .pipe(z.array(z.url({ protocol: /^https?$/ })).min(1, "list at least one URL")),
  /** The audience the gateway signs for this plugin: `pluggie-ext-plugin:<id>`. */
  EXTERNAL_AUDIENCE: z
    .string()
    .regex(/^pluggie-ext-plugin:[a-z][a-z0-9_]{1,39}$/, "pluggie-ext-plugin:<id>")
    .default(audienceOf(PLUGIN_ID)),
  /**
   * What signs the events Pluggie delivers, comma separated (one per environment, or two while
   * rotating). Optional at boot: the secret exists only once the plugin is enabled.
   */
  EVENT_SIGNING_SECRET: z
    .string()
    .default("")
    .transform(list)
    .pipe(z.array(z.string().min(16, "an event secret is at least 16 characters"))),
  /** Whether a new review waits for approval ("on") or is published at once ("off"). */
  REVIEWS_MODERATION: z.enum(["on", "off"]).default("on"),
  /** Who may frame the admin page: CSP `frame-ancestors` sources. */
  ADMIN_FRAME_ANCESTORS: z.string().min(1).default("https: http://localhost:*"),
});

export interface PluginConfig {
  jwksUrls: string[];
  audience: string;
  eventSecrets: string[];
  moderation: boolean;
  frameAncestors: string;
}

/** Parses an environment (or Worker bindings); one error lists every bad key. */
export function loadPluginConfig(env: Readonly<Record<string, unknown>>): PluginConfig {
  const parsed = pluginEnvSchema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join(".") || "(env)"}: ${i.message}`);
    throw new Error(`invalid environment:\n${lines.join("\n")}`);
  }
  const e = parsed.data;
  return {
    jwksUrls: e.KERNEL_JWKS_URL,
    audience: e.EXTERNAL_AUDIENCE,
    eventSecrets: e.EVENT_SIGNING_SECRET,
    moderation: e.REVIEWS_MODERATION === "on",
    frameAncestors: e.ADMIN_FRAME_ANCESTORS,
  };
}

import { pathToFileURL } from "node:url";
import { z } from "zod";

/** `POST` route of the `plugins.install` operation, under `<PLUGGIE_API_URL>/api/manage/v1`. */
export const INSTALL_PATH = "/apps/{appId}/environments/{env}/plugins";

const installEnvSchema = z.object({
  PLUGGIE_API_URL: z.url(),
  PLUGGIE_MANAGEMENT_TOKEN: z.string().min(1),
  PLUGGIE_APP_ID: z.string().min(1),
  PLUGGIE_ENVIRONMENT: z.string().min(1),
  /** The plugin's origin as the gateway reaches it; Pluggie fetches `/.well-known/pluggie-plugin` from it. */
  PLUGIN_URL: z.url(),
});

export interface InstallRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
  /** Where the next steps (enable, events secret) live. */
  pluginsUrl: string;
}

/** The HTTP request that installs the plugin; pure, so a test can check it. */
export function installRequest(
  env: Readonly<Record<string, string | undefined>> = process.env,
): InstallRequest {
  const parsed = installEnvSchema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`);
    throw new Error(`invalid environment:\n${lines.join("\n")}`);
  }
  const c = parsed.data;
  const pluginsUrl = `${c.PLUGGIE_API_URL.replace(/\/+$/, "")}/api/manage/v1${INSTALL_PATH.replace(
    "{appId}",
    encodeURIComponent(c.PLUGGIE_APP_ID),
  ).replace("{env}", encodeURIComponent(c.PLUGGIE_ENVIRONMENT))}`;
  return {
    url: pluginsUrl,
    pluginsUrl,
    headers: {
      authorization: `Bearer ${c.PLUGGIE_MANAGEMENT_TOKEN}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ endpoint: c.PLUGIN_URL.replace(/\/+$/, "") }),
  };
}

const installedSchema = z.object({
  id: z.string(),
  version: z.string(),
  grants: z.array(z.string()),
  services: z.array(z.object({ id: z.string(), optional: z.boolean().optional() })),
});

/** What to do after the install: the plugin is installed but off until it is enabled. */
export function nextSteps(pluginsUrl: string, installed: z.infer<typeof installedSchema>): string {
  const required = installed.services.filter((s) => !s.optional).map((s) => s.id);
  const approve = JSON.stringify({ approveGrants: installed.grants });
  return [
    `installed ${installed.id}@${installed.version}, not enabled yet.`,
    `1. Turn on the services it needs (${required.join(", ") || "none"}); Webhooks comes with its events.`,
    `2. Enable it, approving the grants it asks for:`,
    `   curl -X POST -H "authorization: Bearer $PLUGGIE_MANAGEMENT_TOKEN" -H "content-type: application/json" \\`,
    `     -d '${approve}' ${pluginsUrl}/${installed.id}/enable`,
    `3. Read its events secret and set it as EVENT_SIGNING_SECRET on the plugin, then restart it:`,
    `   curl -H "authorization: Bearer $PLUGGIE_MANAGEMENT_TOKEN" ${pluginsUrl}/${installed.id}/events-secret`,
  ].join("\n");
}

async function main(): Promise<void> {
  const req = installRequest();
  const res = await fetch(req.url, { method: "POST", headers: req.headers, body: req.body });
  const text = await res.text();
  if (!res.ok) throw new Error(`install refused (${res.status}): ${text}`);
  process.stdout.write(`${nextSteps(req.pluginsUrl, installedSchema.parse(JSON.parse(text)))}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}

import { serve } from "@hono/node-server";
import pg from "pg";
import { z } from "zod";
import { createPluginApp, JwksKeys, createLogger, loadPluginConfig } from "./plugin/index.js";
import { migrateSchema } from "./postgres/migrate.js";
import { createPgReviewStore, MIGRATIONS, SCHEMA } from "./postgres/store.js";

const log = createLogger();
const config = loadPluginConfig(process.env);
const { PORT, DATABASE_URL } = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DATABASE_URL: z.string().min(1),
  })
  .parse(process.env);

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 10 });
await migrateSchema(pool, { schema: SCHEMA, migrations: MIGRATIONS });

// Keys load on the first signed call; a gateway that is down at boot must not stop the plugin.
const keys = new JwksKeys({ urls: config.jwksUrls });
keys
  .refresh()
  .catch((err: unknown) => log.warn("gateway keys not loaded yet", { error: String(err) }));

const app = createPluginApp({ config, store: createPgReviewStore(pool), keys, log });
const server = serve({ fetch: app.fetch, port: PORT }, (info) =>
  log.info("listening", { port: info.port }),
);

let closing = false;
const shutdown = (): void => {
  if (closing) return;
  closing = true;
  server.close(() => void pool.end().then(() => process.exit(0)));
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

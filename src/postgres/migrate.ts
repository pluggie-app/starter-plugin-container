import { createHash } from "node:crypto";
import { z } from "zod";
import { WireError } from "../plugin/errors.js";
import { queryRows, quoteIdent, type Pool } from "./sql.js";

/**
 * One step of a service's schema. The list is append-only: a shipped step is never edited or
 * removed (databases already ran it); change the schema with a new, higher version. Statements
 * run with search_path set to the service's schema, so they may use bare names.
 */
export interface Migration {
  version: number;
  name: string;
  statements: string[];
}

const migrationsSchema = z
  .array(
    z.object({
      version: z.int().positive(),
      name: z.string().min(1),
      statements: z.array(z.string().min(1)).min(1),
    }),
  )
  .refine((ms) => ms.every((m, i) => i === 0 || m.version > (ms[i - 1]?.version ?? 0)), {
    message: "migration versions must be strictly increasing",
  });

const versionRow = z.object({ v: z.number() });
const takenRow = z.object({ taken: z.boolean() });

/** Stable per schema, so runners for one schema serialize and other schemas never wait. */
export function migrationLockKey(schema: string): string {
  return createHash("sha256")
    .update(`pluggie-kit:migrate:${schema}`)
    .digest()
    .readBigInt64BE(0)
    .toString();
}

export interface MigrateResult {
  from: number;
  to: number;
  applied: number[];
}

/**
 * Brings the service's own schema up to date. Serialized by an advisory lock per schema; each
 * step commits with its version row in `<schema>._schema_migrations`, so a failure leaves the
 * schema at the last good step. A schema that holds tables but no marker is someone else's:
 * refused, nothing written.
 */
export async function migrateSchema(
  pool: Pool,
  opts: { schema: string; migrations: Migration[] },
): Promise<MigrateResult> {
  const schema = quoteIdent(opts.schema);
  const migrations = migrationsSchema.parse(opts.migrations);
  const marker = `${schema}."_schema_migrations"`;
  const lock = migrationLockKey(opts.schema);
  const client = await pool.connect();
  let failed = false;
  try {
    await client.query("SELECT pg_advisory_lock($1)", [lock]);
    const [state] = await queryRows(
      client,
      takenRow,
      `SELECT EXISTS (
         SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1
       ) AND NOT EXISTS (
         SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = $1 AND c.relname = '_schema_migrations'
       ) AS taken`,
      [opts.schema],
    );
    if (state?.taken) {
      throw new WireError(
        "E_DATABASE_SCHEMA_TAKEN",
        `schema ${schema} already holds tables this plugin did not create`,
        409,
      );
    }
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
    await client.query(`CREATE TABLE IF NOT EXISTS ${marker} (
      version integer PRIMARY KEY,
      name text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const [row] = await queryRows(
      client,
      versionRow,
      `SELECT coalesce(max(version), 0)::int AS v FROM ${marker}`,
    );
    const from = row?.v ?? 0;
    const applied: number[] = [];
    for (const m of migrations.filter((m) => m.version > from)) {
      try {
        await client.query("BEGIN");
        await client.query(`SET LOCAL search_path TO ${schema}`);
        for (const statement of m.statements) await client.query(statement);
        await client.query(`INSERT INTO ${marker} (version, name) VALUES ($1, $2)`, [
          m.version,
          m.name,
        ]);
        await client.query("COMMIT");
      } catch (cause) {
        throw new Error(`migration ${m.version} (${m.name}) of ${schema} failed`, { cause });
      }
      applied.push(m.version);
    }
    await client.query("SELECT pg_advisory_unlock($1)", [lock]);
    return { from, to: applied.at(-1) ?? from, applied };
  } catch (err) {
    failed = true;
    throw err;
  } finally {
    // A failed run's connection is destroyed: that rolls back the open step and drops the lock.
    client.release(failed);
  }
}

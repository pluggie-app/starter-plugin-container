import pg from "pg";
import { describe, expect, it } from "vitest";
import { migrateSchema } from "../src/postgres/migrate.js";
import { createPgReviewStore, MIGRATIONS, SCHEMA } from "../src/postgres/store.js";
import { ENV_A, ENV_B, createHarness, withDatabase } from "./support.js";

const review = { subject: "sku-1", rating: 4, body: "Fine" };

describe.skipIf(!process.env.DATABASE_URL)("postgres store", () => {
  it("migrates once, serves the plugin and scopes by environment", async () => {
    await withDatabase(async (url) => {
      const pool = new pg.Pool({ connectionString: url, max: 4 });
      try {
        expect(
          (await migrateSchema(pool, { schema: SCHEMA, migrations: MIGRATIONS })).applied,
        ).toEqual([1]);
        expect(
          (await migrateSchema(pool, { schema: SCHEMA, migrations: MIGRATIONS })).applied,
        ).toEqual([]);
        const h = await createHarness({ store: createPgReviewStore(pool) });
        const created = (await (await h.op("submit", { body: review })).json()) as { id: string };
        const other = await h.signer.sign({ environmentId: ENV_B });
        expect(await (await h.op("list", { token: other })).json()).toEqual({ reviews: [] });
        expect((await h.op("approve", { token: other, body: { id: created.id } })).status).toBe(
          404,
        );
        const approved = (await (await h.op("approve", { body: { id: created.id } })).json()) as {
          status: string;
          approvedAt: string;
          createdAt: string;
        };
        expect(approved.status).toBe("approved");
        expect(approved.approvedAt).toMatch(/Z$/);
        const again = (await (await h.op("approve", { body: { id: created.id } })).json()) as {
          approvedAt: string;
        };
        expect(again.approvedAt).toBe(approved.approvedAt);
        expect(await h.store.recordEvent(ENV_A, { id: "e1", type: "t" })).toBe(true);
        expect(await h.store.recordEvent(ENV_A, { id: "e1", type: "t" })).toBe(false);
        expect(await h.store.recordEvent(ENV_B, { id: "e1", type: "t" })).toBe(true);
        await h.store.ping();
      } finally {
        await pool.end();
      }
    });
  });

  it("refuses a schema it did not create", async () => {
    await withDatabase(async (url) => {
      const pool = new pg.Pool({ connectionString: url, max: 2 });
      try {
        await pool.query(`CREATE SCHEMA ${SCHEMA}`);
        await pool.query(`CREATE TABLE ${SCHEMA}.stranger (x int)`);
        await expect(
          migrateSchema(pool, { schema: SCHEMA, migrations: MIGRATIONS }),
        ).rejects.toMatchObject({
          code: "E_DATABASE_SCHEMA_TAKEN",
        });
      } finally {
        await pool.end();
      }
    });
  });
});

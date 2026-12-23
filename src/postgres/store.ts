import { z } from "zod";
import { reviewSchema, type ListQuery, type Review } from "../plugin/model.js";
import type { ReviewStore } from "../plugin/store.js";
import type { Migration } from "./migrate.js";
import { queryRows, type Pool } from "./sql.js";

/** The plugin's own schema in the database; it never touches another. */
export const SCHEMA = "plugin_reviews";

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "reviews and processed events",
    statements: [
      `CREATE TABLE reviews (
         environment_id uuid NOT NULL,
         id uuid NOT NULL,
         subject text NOT NULL,
         rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
         body text NOT NULL,
         author text NOT NULL,
         status text NOT NULL CHECK (status IN ('pending', 'approved')),
         created_at timestamptz NOT NULL,
         approved_at timestamptz,
         PRIMARY KEY (environment_id, id)
       )`,
      `CREATE INDEX reviews_by_status ON reviews (environment_id, status, created_at DESC)`,
      `CREATE TABLE processed_events (
         environment_id uuid NOT NULL,
         event_id text NOT NULL,
         type text NOT NULL,
         received_at timestamptz NOT NULL DEFAULT now(),
         PRIMARY KEY (environment_id, event_id)
       )`,
    ],
  },
];

const COLUMNS = `id, subject, rating, body, author, status,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",
  to_char(approved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "approvedAt"`;

/** Reviews in Postgres; every statement is scoped by `environment_id`. */
export function createPgReviewStore(pool: Pool): ReviewStore {
  const t = (table: string): string => `"${SCHEMA}".${table}`;
  return {
    async insert(environmentId, r) {
      await pool.query(
        `INSERT INTO ${t("reviews")}
           (environment_id, id, subject, rating, body, author, status, created_at, approved_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          environmentId,
          r.id,
          r.subject,
          r.rating,
          r.body,
          r.author,
          r.status,
          r.createdAt,
          r.approvedAt,
        ],
      );
    },

    async approve(environmentId, id, at) {
      const [row] = await queryRows(
        pool,
        reviewSchema,
        `UPDATE ${t("reviews")}
            SET status = 'approved', approved_at = coalesce(approved_at, $3)
          WHERE environment_id = $1 AND id = $2
        RETURNING ${COLUMNS}`,
        [environmentId, id, at],
      );
      return row;
    },

    list(environmentId, query: ListQuery): Promise<Review[]> {
      return queryRows(
        pool,
        reviewSchema,
        `SELECT ${COLUMNS} FROM ${t("reviews")}
          WHERE environment_id = $1
            AND ($2::text IS NULL OR status = $2)
            AND ($3::text IS NULL OR subject = $3)
          ORDER BY created_at DESC, id
          LIMIT $4`,
        [environmentId, query.status ?? null, query.subject ?? null, query.limit],
      );
    },

    async recordEvent(environmentId, event) {
      const rows = await queryRows(
        pool,
        z.object({ event_id: z.string() }),
        `INSERT INTO ${t("processed_events")} (environment_id, event_id, type)
         VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING event_id`,
        [environmentId, event.id, event.type],
      );
      return rows.length > 0;
    },

    async ping() {
      await pool.query("SELECT 1");
    },
  };
}

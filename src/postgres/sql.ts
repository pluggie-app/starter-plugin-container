import { z } from "zod";

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;

/** A Postgres identifier interpolated into SQL: validated, then double-quoted. */
export function quoteIdent(name: string): string {
  if (!IDENTIFIER.test(name)) {
    throw new Error(`invalid SQL identifier ${JSON.stringify(name)}: expected ${IDENTIFIER}`);
  }
  return `"${name}"`;
}

/** What the wire module needs of a pg client: a Pool, PoolClient or Client all fit. */
export interface Queryable {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

/** A checked-out connection; `release(true)` destroys it, which rolls back an open transaction. */
export interface PooledClient extends Queryable {
  release(destroy?: boolean): void;
}

export interface Pool extends Queryable {
  connect(): Promise<PooledClient>;
}

/** Rows cross a boundary (the database), so they are parsed like any other input. */
export async function queryRows<T extends z.ZodType>(
  db: Queryable,
  row: T,
  text: string,
  values?: unknown[],
): Promise<z.infer<T>[]> {
  const { rows } = await db.query(text, values);
  return z.array(row).parse(rows);
}

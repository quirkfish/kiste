// For index tests: record the queries a domain function actually runs and read their plans, instead of rebuilding the
// SQL in the test.
import type { Db } from "../src/db/index.ts";

/**
 * Runs `run` and returns `EXPLAIN QUERY PLAN` of every query prepared meanwhile whose SQL matches `match` (the details
 * of each row joined by newlines). The parameters are placeholders for the plan (`"x"`); SQLite plans independently of
 * their values.
 */
export function queryPlans(db: Db, match: RegExp, run: () => void): string[] {
  const client = db.$client;
  const prepare = client.prepare;
  const seen: string[] = [];
  client.prepare = ((source: string) => {
    seen.push(source);
    return prepare.call(client, source);
  }) as typeof prepare;
  try {
    run();
  } finally {
    client.prepare = prepare;
  }
  return seen
    .filter((source) => match.test(source))
    .map((source) => {
      const params = Array.from(source.matchAll(/\?/g), () => "x");
      const rows = prepare.call(client, `EXPLAIN QUERY PLAN ${source}`).all(params) as {
        detail: string;
      }[];
      return rows.map((r) => r.detail).join("\n");
    });
}

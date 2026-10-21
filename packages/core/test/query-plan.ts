// Für Tests von Indizes: die Abfragen, die eine Domänenfunktion wirklich stellt, mitschneiden und ihren Plan lesen, statt
// das SQL im Test nachzubauen.
import type { Db } from "../src/db/index.ts";

/**
 * Führt `run` aus und liefert `EXPLAIN QUERY PLAN` jeder dabei vorbereiteten Abfrage, deren SQL `match` trifft (Details
 * je Zeile mit Zeilenumbruch verbunden). Die Parameter sind für den Plan Platzhalter (`"x"`); SQLite plant unabhängig
 * von ihren Werten.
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

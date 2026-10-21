// Vollständigkeit des Audit-Logs (ADR 0018): `ROUTE_AUDIT` deckt dieselben Routen wie `ROUTE_ACCESS` ab, außer `GET`.
import { AUDIT_ACTIONS, type AuditAction } from "@kiste/core";
import { describe, expect, it, test } from "vitest";
import {
  ALLOWED_PENDING,
  AUDIT_WITHOUT_ROUTE,
  AUDITED_READS,
  ROUTE_AUDIT,
  type RouteAudit,
} from "./audit-routes.ts";
import { PUBLIC_ROUTES, ROUTE_ACCESS } from "./scopes.ts";
import { testApp } from "./testing.ts";

const FILE = "apps/server/src/audit-routes.ts";

/** Routen, die einen Eintrag brauchen: alle außer `GET`, dazu die zwei Datei-Routen. */
const needsEntry = (key: string) => !key.startsWith("GET ") || AUDITED_READS.has(key);

/** Gruppe, unter der eine neue Route übergangsweise steht, nach ihrem Pfad geschätzt. */
function suggestedGroup(key: string) {
  if (/download|\/files\//.test(key)) return "downloads";
  if (/\/(setup|auth|tokens|agents|accounts|account-links|invitations|members|users)\b/.test(key)) {
    return "accounts";
  }
  return "content";
}

function missingEntry(key: string) {
  return (
    `${key}: Eintrag in ${FILE} fehlt. Aktionen aus dem Katalog, { none: "Grund" } oder übergangsweise ` +
    `{ pending: "${suggestedGroup(key)}" } (erlaubt: ${ALLOWED_PENDING.join(", ") || "keine mehr"})`
  );
}

const isNone = (entry: RouteAudit): entry is { none: string } => "none" in entry;
const isPending = (entry: RouteAudit): entry is { pending: (typeof ALLOWED_PENDING)[number] } =>
  "pending" in entry;
const actionsOf = (entry: RouteAudit): readonly AuditAction[] =>
  Array.isArray(entry) ? entry : [];

describe("Audit-Tabelle", () => {
  test("dieselben Routen wie die Scope-Tabelle, außer GET (bis auf die Datei-Routen)", () => {
    const expected = [...ROUTE_ACCESS.keys()].filter(needsEntry);
    const missing = expected.filter((key) => !ROUTE_AUDIT.has(key)).map(missingEntry);
    expect(missing).toEqual([]);
    const extra = [...ROUTE_AUDIT.keys()].filter(
      (key) => !ROUTE_ACCESS.has(key) || !needsEntry(key),
    );
    expect(extra).toEqual([]);
    // Die benannte Lücke: Blobs per SHA-256 lesen bleibt ohne Eintrag.
    expect(ROUTE_AUDIT.has("GET /api/v1/blobs/:sha256")).toBe(false);
    for (const key of AUDITED_READS) expect(ROUTE_ACCESS.has(key), key).toBe(true);
  });

  test("die Meldung einer fehlenden Route nennt Datei und Gruppe", () => {
    expect(missingEntry("POST /api/v1/accounts/:id/disable")).toContain(FILE);
    expect(missingEntry("POST /api/v1/accounts/:id/disable")).toContain('pending: "accounts"');
    expect(missingEntry("POST /api/v1/assets/:id/pin")).toContain('pending: "content"');
  });

  test("jede genannte Aktion steht im Katalog, ohne Doppel", () => {
    const catalog = new Set<string>(AUDIT_ACTIONS);
    for (const [key, entry] of ROUTE_AUDIT) {
      if (isNone(entry) || isPending(entry)) continue;
      expect(entry.length, key).toBeGreaterThan(0);
      expect(new Set(entry).size, key).toBe(entry.length);
      expect(
        entry.filter((action) => !catalog.has(action)),
        key,
      ).toEqual([]);
    }
    expect(AUDIT_WITHOUT_ROUTE.filter((action) => !catalog.has(action))).toEqual([]);
  });

  test("jedes `none` hat einen Grund, jedes `pending` eine erlaubte Gruppe", () => {
    for (const [key, entry] of ROUTE_AUDIT) {
      if (isNone(entry)) expect(entry.none.trim(), key).not.toBe("");
      if (isPending(entry)) expect(ALLOWED_PENDING, key).toContain(entry.pending);
    }
  });

  // Scharf, sobald das letzte Hook-Issue seine Gruppe aus `ALLOWED_PENDING` gestrichen hat.
  it.skipIf(ALLOWED_PENDING.length > 0)(
    "jede Katalogaktion außer denen ohne Route kommt in einem Eintrag vor",
    () => {
      const named = new Set([...ROUTE_AUDIT.values()].flatMap(actionsOf));
      const unnamed = AUDIT_ACTIONS.filter(
        (action) => !named.has(action) && !AUDIT_WITHOUT_ROUTE.includes(action),
      );
      expect(unnamed).toEqual([]);
      expect(AUDIT_WITHOUT_ROUTE.filter((action) => named.has(action))).toEqual([]);
    },
  );
});

describe("öffentliche Routen", () => {
  /** Pfad der Route mit `x` für jeden Parameter. */
  const pathOf = (key: string) =>
    (key.split(" ")[1] ?? "").replace(/:\w+(\{[^}]+\})?/g, "x").replace(/\*$/, "x");

  test("schreiben bei unsinniger Eingabe nichts ins Audit-Log", async () => {
    const { app, db } = testApp();
    expect(PUBLIC_ROUTES.size).toBeGreaterThan(0);
    for (const key of PUBLIC_ROUTES) {
      const method = key.split(" ")[0] ?? "";
      const bodies = method === "GET" ? [undefined] : [undefined, "", "{nicht json", '{"x":1}'];
      for (const body of bodies) {
        const res = await app.request(`${pathOf(key)}?sig=x&exp=x`, {
          method: method === "ALL" ? "POST" : method,
          headers: body === undefined ? {} : { "Content-Type": "application/json" },
          body,
        });
        expect(res.status, `${key} mit ${JSON.stringify(body)}`).toBeLessThan(500);
      }
    }
    const { n } = db.$client.prepare("SELECT count(*) AS n FROM audit_events").get() as {
      n: number;
    };
    expect(n).toBe(0);
  });
});

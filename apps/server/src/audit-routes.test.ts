// Vollständigkeit des Audit-Logs (ADR 0018): `ROUTE_AUDIT` deckt dieselben Routen wie `ROUTE_ACCESS` ab, außer `GET`.
import { AUDIT_ACTIONS, type AuditAction, auditClassOf } from "@kiste/core";
import { schema } from "@kiste/core/db";
import { describe, expect, it, test } from "vitest";
import {
  ALLOWED_PENDING,
  AUDIT_WITHOUT_ROUTE,
  AUDITED_READS,
  ROUTE_AUDIT,
  type RouteAudit,
} from "./audit-routes.ts";
import { PUBLIC_ROUTES, ROUTE_ACCESS } from "./scopes.ts";
import { TEST_TOKEN, testApp } from "./testing.ts";

const FILE = "apps/server/src/audit-routes.ts";

/** Routen, die einen Eintrag brauchen: alle außer `GET`, dazu die zwei Datei-Routen. */
const needsEntry = (key: string) => !key.startsWith("GET ") || AUDITED_READS.has(key);

/** Gruppe, unter der eine neue Route übergangsweise steht, nach ihrem Pfad geschätzt. */
function suggestedGroup(key: string) {
  if (/\/(setup|auth|tokens|agents|accounts|account-links|invitations|members|users)\b/.test(key)) {
    return "accounts";
  }
  return "content";
}

function missingEntry(key: string) {
  const group = suggestedGroup(key);
  const pending = (ALLOWED_PENDING as readonly string[]).includes(group)
    ? ` oder übergangsweise { pending: "${group}" }`
    : "";
  return `${key}: Eintrag in ${FILE} fehlt. Aktionen aus dem Katalog oder { none: "Grund" }${pending}`;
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

  test("die Meldung einer fehlenden Route nennt die Datei, aber keine Übergangsgruppe mehr", () => {
    expect(missingEntry("POST /api/v1/accounts/:id/disable")).toContain(FILE);
    // Inhalt (#205) und Konten (#206) sind fertig verdrahtet: Eine neue Route braucht Aktionen oder `none`.
    expect(ALLOWED_PENDING).toEqual([]);
    expect(missingEntry("POST /api/v1/accounts/:id/disable")).not.toContain("pending");
    expect(missingEntry("POST /api/v1/assets/:id/pin")).not.toContain("pending");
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

describe("Zugriffe (Klasse Zugriff)", () => {
  /** Ein Projekt mit einer Version und ihrer Datei `a.txt`, angefragt mit dem Admin-Token. */
  async function fixture() {
    const t = testApp();
    const project = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
    const asset = (await t.api("POST", "/assets", { project: project.id, name: "Anker" })).body;
    const sha256 = await t.upload("0123456789", "text/plain");
    await t.api("POST", `/assets/${asset.id}/versions`, {
      files: [{ path: "a.txt", sha256, role: "main" }],
    });
    const get = async (path: string) =>
      t.app.request(path, { headers: { Authorization: `Bearer ${TEST_TOKEN}` } });
    const downloadUrl = async () =>
      (await t.api("POST", "/download-urls", { assetId: asset.id, version: 1, path: "a.txt" })).body
        .url as string;
    return { ...t, asset, get, downloadUrl };
  }
  type Fixture = Awaited<ReturnType<typeof fixture>>;

  /**
   * Je Route mit Aktionen der Klasse Zugriff ein erfolgreicher Request. `login.locked` (Klasse Zugriff, über den Guard
   * von Login und Passwortwechsel) testet `audit-login-lock.test.ts`.
   */
  const SCENARIOS: Record<string, (t: Fixture) => Promise<Response>> = {
    "GET /api/v1/assets/:id/versions/:n{[0-9]+}/files/:path{.+}": (t) =>
      t.get(`/api/v1/assets/${t.asset.id}/versions/1/files/a.txt`),
    "POST /api/v1/download-urls": async (t) =>
      t.app.request("/api/v1/download-urls", {
        method: "POST",
        headers: { Authorization: `Bearer ${TEST_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({ assetId: t.asset.id, version: 1, path: "a.txt" }),
      }),
    "GET /api/v1/downloads/:id": async (t) => {
      const { pathname, search } = new URL(await t.downloadUrl());
      return t.app.request(pathname + search);
    },
  };

  const accessActions = (entry: RouteAudit) =>
    actionsOf(entry).filter(
      (action) => auditClassOf(action) === "access" && action !== "login.locked",
    );
  const accessRoutes = [...ROUTE_AUDIT].filter(([, entry]) => accessActions(entry).length > 0);

  test("zu jeder Route mit Zugriffs-Aktionen gibt es ein Szenario", () => {
    expect(Object.keys(SCENARIOS).sort()).toEqual(accessRoutes.map(([key]) => key).sort());
  });

  test.each(accessRoutes)("%s schreibt seinen Zugriff", async (key, entry) => {
    const scenario = SCENARIOS[key];
    if (!scenario) throw new Error(`${key}: Szenario fehlt`);
    const t = await fixture();
    const rows = () =>
      t.db
        .select()
        .from(schema.auditEvents)
        .all()
        .filter((r) => (accessActions(entry) as string[]).includes(r.action));
    const before = rows().length;
    const res = await scenario(t);
    expect(res.status, key).toBeLessThan(300);
    expect(rows().length, key).toBe(before + 1);
    t.db.$client.close();
  });
});

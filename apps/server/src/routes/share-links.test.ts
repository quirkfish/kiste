// Gast-Links verwalten über die API (F-76, ADR 0019): anlegen, auflisten, widerrufen; wer darf (Orakel unabhängig von der
// Scope-Tabelle), Token-Sperre, gleiche 404, Reihenfolge der Prüfungen, kein Token in Datenbank, Log und Antworten,
// Audit und das Widerrufen beim Deaktivieren über die Konten-Route.
import { Writable } from "node:stream";
import { removeMember } from "@kiste/core/db";
import { pino } from "pino";
import { describe, expect, test } from "vitest";
import { TEST_PUBLIC_URL, testApp } from "../testing.ts";

type App = ReturnType<typeof testApp>;
type Client = {
  // biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten.
  request: (method: string, path: string, body?: unknown) => Promise<any>;
};

const DAY = 24 * 60 * 60 * 1000;
const ASSET_404 = { error: { code: "not_found", message: "Asset nicht gefunden" } };
const LINK_404 = { error: { code: "not_found", message: "Gast-Link nicht gefunden" } };

/** Inhalt aller Tabellen als Text, um nach dem Klartext eines Tokens zu suchen. */
function dump(db: App["db"]) {
  const tables = db.$client
    .prepare("select name from sqlite_master where type = 'table'")
    .all() as { name: string }[];
  return JSON.stringify(
    tables.map(({ name }) => db.$client.prepare(`select * from "${name}"`).all()),
  );
}

const auditRows = (t: App) =>
  t.db.$client.prepare("SELECT * FROM audit_events ORDER BY id").all() as {
    action: string;
    actor_id: string | null;
    project_id: string | null;
    target_type: string;
    target_id: string;
    target_ref: string;
    details: string;
  }[];

/**
 * Projekte `space-boys` (A) und `geheim` (B), je ein Asset mit Version (`anker` in A, `tresor` in B), in A ein Set und
 * ein Asset ohne Version. Menschen nach Rolle in A; `bea` ist nur in B Bearbeiterin, `nora` nirgends Mitglied, `vera2` in
 * A Betrachterin und in B Bearbeiterin (kommt an der Boden-Regel vorbei).
 */
async function seed(options: Parameters<typeof testApp>[0] = {}) {
  const t = testApp(options);
  const a = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
  const b = (await t.api("POST", "/projects", { name: "Geheim" })).body;
  const sha256 = await t.upload("hallo", "text/plain");
  const version = { files: [{ path: "a.txt", sha256, role: "main" }] };
  const anker = (await t.api("POST", "/assets", { project: a.id, name: "Anker", version })).body;
  const tresor = (await t.api("POST", "/assets", { project: b.id, name: "Tresor", version })).body;
  const empty = (await t.api("POST", "/assets", { project: a.id, name: "Leer" })).body;
  const set = (await t.api("POST", `/projects/${a.slug}/candidate-sets`, { name: "Lauf" })).body;
  await t.api("POST", `/candidate-sets/${set.id}/candidates`, { candidates: [version] });
  const people = {
    viewer: t.user("vera", { projects: { [a.id]: "viewer" } }),
    commenter: t.user("conny", { projects: { [a.id]: "commenter" } }),
    editor: t.user("ed", { projects: { [a.id]: "editor" } }),
    editor2: t.user("eddi", { projects: { [a.id]: "editor" } }),
    projectAdmin: t.user("pia", { projects: { [a.id]: "project_admin" } }),
    globalAdmin: t.user("rainer", { isAdmin: true }),
    bea: t.user("bea", { projects: { [b.id]: "editor" } }),
    nora: t.user("nora"),
    vera2: t.user("vera2", { projects: { [a.id]: "viewer", [b.id]: "editor" } }),
  };
  // `last_admin` zählt nur Admins mit Passwort; `t.user()` setzt keines.
  t.db.$client
    .prepare("UPDATE users SET password_hash = 'x' WHERE id = ?")
    .run(people.globalAdmin.id);
  const sha = sha256;
  return { ...t, a, b, anker, tresor, empty, set, people, sha, version };
}
type Seed = Awaited<ReturnType<typeof seed>>;

/** Legt als `client` einen Link auf `assetId` an; der Status muss 201 sein. */
async function link(client: Client, assetId: string, body: Record<string, unknown> = {}) {
  const res = await client.request("POST", "/share-links", { assetId, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; url: string; version: number; expiresAt: string };
}

describe("anlegen", () => {
  test("201 mit id, url, label, version, expiresAt, createdAt; Standard 7 Tage und die aktuelle Version", async () => {
    const s = await seed();
    const before = Date.now();
    const res = await s.people.editor.request("POST", "/share-links", {
      assetId: s.anker.id,
      label: "  Studio Foo ",
    });
    expect(res.status).toBe(201);
    expect(Object.keys(res.body).sort()).toEqual(
      ["createdAt", "expiresAt", "id", "label", "url", "version"].sort(),
    );
    expect(res.body.url).toMatch(new RegExp(`^${TEST_PUBLIC_URL}/s/[A-Za-z0-9_-]{43}$`));
    expect(res.body).toMatchObject({ label: "Studio Foo", version: 1 });
    const lifetime = Date.parse(res.body.expiresAt) - Date.parse(res.body.createdAt);
    expect(lifetime).toBe(7 * DAY);
    expect(Date.parse(res.body.createdAt)).toBeGreaterThanOrEqual(before - 1);
  });

  test("öffentliche Adresse mit Schrägstrich am Ende ergibt keinen doppelten", async () => {
    const s = await seed({ publicUrl: "https://kiste.example/" });
    const res = await s.app.request("/api/v1/share-links", {
      method: "POST",
      headers: {
        Cookie: s.people.editor.cookie,
        Origin: "https://kiste.example",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ assetId: s.anker.id }),
    });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { url: string }).url).toMatch(
      /^https:\/\/kiste\.example\/s\/[A-Za-z0-9_-]{43}$/,
    );
  });

  test("die Version ist eingefroren: nach neuer Version und make-current zeigt der Link weiter die gewählte", async () => {
    const s = await seed();
    const first = await link(s.people.editor, s.anker.id);
    await s.api("POST", `/assets/${s.anker.id}/versions`, s.version);
    const chosen = await link(s.people.editor, s.anker.id, { version: 1 });
    const current = await link(s.people.editor, s.anker.id);
    expect([first.version, chosen.version, current.version]).toEqual([1, 1, 2]);
    expect((await s.api("POST", `/assets/${s.anker.id}/versions/1/make-current`)).status).toBe(200);
    await s.api("POST", `/assets/${s.anker.id}/versions`, s.version);
    const list = (await s.people.editor.request("GET", `/assets/${s.anker.id}/share-links`)).body;
    expect(list.items.map((l: { id: string; version: number }) => [l.id, l.version])).toEqual([
      [current.id, 2],
      [chosen.id, 1],
      [first.id, 1],
    ]);
  });

  test("Eingaben: 400 für Laufzeit 0, 91, 1,5 und Etikett über 100; 422 Set und ohne Version; 409 archiviert; 404 Version", async () => {
    const s = await seed();
    const ed = s.people.editor;
    const send = (body: Record<string, unknown>) =>
      ed.request("POST", "/share-links", { assetId: s.anker.id, ...body });
    for (const body of [
      { expiresInDays: 0 },
      { expiresInDays: 91 },
      { expiresInDays: 1.5 },
      { label: "x".repeat(101) },
      { version: 0 },
      { extra: true },
    ]) {
      const res = await send(body);
      expect([res.status, res.body.error.code], JSON.stringify(body)).toEqual([
        400,
        "validation_failed",
      ]);
    }
    expect((await ed.request("POST", "/share-links", {})).status).toBe(400);
    expect((await send({ label: ` ${"x".repeat(100)} ` })).body.label).toHaveLength(100);
    expect((await send({ expiresInDays: 90 })).status).toBe(201);
    expect((await send({ version: 2 })).body).toEqual({
      error: { code: "not_found", message: "Version nicht gefunden" },
    });
    for (const assetId of [s.set.id, s.empty.id]) {
      const res = await ed.request("POST", "/share-links", { assetId });
      expect([res.status, res.body.error.code], assetId).toEqual([422, "invalid"]);
    }
    await s.api("POST", `/assets/${s.anker.id}/archive`);
    expect([(await send({})).status, (await send({})).body.error.code]).toEqual([409, "conflict"]);
    await s.api("POST", `/assets/${s.anker.id}/unarchive`);
    await s.api("POST", `/projects/${s.a.slug}/archive`);
    expect((await send({})).status).toBe(409);
  });
});

describe("Sicherheit: Token nirgends gespeichert", () => {
  test("weder in einer Tabelle (auch audit_events) noch im Request-Log noch in Liste oder Widerruf", async () => {
    let log = "";
    const sink = new Writable({
      write(chunk, _encoding, done) {
        log += chunk;
        done();
      },
    });
    const s = await seed({ logger: pino({ level: "trace" }, sink) });
    const created = await link(s.people.editor, s.anker.id, { label: "Studio Foo" });
    const token = created.url.split("/s/")[1] ?? "";
    expect(token).toHaveLength(43);
    const list = await s.people.editor.request("GET", `/assets/${s.anker.id}/share-links`);
    const revoked = await s.people.editor.request("POST", `/share-links/${created.id}/revoke`);
    expect(list.status).toBe(200);
    expect(revoked.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain(token);
    expect(JSON.stringify(revoked.body)).not.toContain(token);
    expect(dump(s.db)).not.toContain(token);
    expect(log).toContain("/api/v1/share-links");
    expect(log).not.toContain(token);
    // Das Etikett geht nie ins Audit-Log.
    expect(JSON.stringify(auditRows(s))).not.toContain("Studio Foo");
  });
});

describe("Sicherheit: nur Session", () => {
  test("jedes API-Token 403 token_not_allowed, das Admin-Token 403 forbidden, ohne Anmeldung 401", async () => {
    const s = await seed();
    const own = await link(s.people.editor, s.anker.id);
    const bot = s.agent("comfy-bot");
    const tokens = [
      ...([["read"], ["write"], ["comment"], ["read", "write", "comment"]] as const).map((scopes) =>
        s.token(s.people.editor.id, { scopes: [...scopes] }),
      ),
      s.token(s.people.projectAdmin.id),
      s.token(s.people.globalAdmin.id),
      s.token(bot.id),
      s.token(bot.id, { projects: [s.a.id] }),
    ];
    const requests: [string, string, unknown?][] = [
      ["POST", "/share-links", { assetId: s.anker.id }],
      ["GET", `/assets/${s.anker.id}/share-links`],
      ["POST", `/share-links/${own.id}/revoke`],
    ];
    for (const [method, path, body] of requests) {
      for (const client of tokens) {
        const res = await client.request(method, path, body);
        expect([res.status, res.body.error.code], `${method} ${path}`).toEqual([
          403,
          "token_not_allowed",
        ]);
      }
      const admin = await s.api(method, path, body);
      expect([admin.status, admin.body.error.code], `${method} ${path}`).toEqual([
        403,
        "forbidden",
      ]);
      const anonymous = await s.app.request(`/api/v1${path}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      expect(anonymous.status, `${method} ${path}`).toBe(401);
    }
    // Nichts angelegt, nichts widerrufen.
    const list = (await s.people.editor.request("GET", `/assets/${s.anker.id}/share-links`)).body;
    expect(list.items.map((l: { id: string; state: string }) => [l.id, l.state])).toEqual([
      [own.id, "active"],
    ]);
  });

  test("POST mit Cookie und fremdem Origin: 403 (CSRF)", async () => {
    const s = await seed();
    const own = await link(s.people.editor, s.anker.id);
    for (const path of ["/share-links", `/share-links/${own.id}/revoke`]) {
      const res = await s.app.request(`/api/v1${path}`, {
        method: "POST",
        headers: {
          Cookie: s.people.editor.cookie,
          Origin: "https://evil.example",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(path === "/share-links" ? { assetId: s.anker.id } : {}),
      });
      expect([res.status, ((await res.json()) as { error: { code: string } }).error.code]).toEqual([
        403,
        "forbidden",
      ]);
    }
    const list = (await s.people.editor.request("GET", `/assets/${s.anker.id}/share-links`)).body;
    expect(list.items.map((l: { id: string; state: string }) => [l.id, l.state])).toEqual([
      [own.id, "active"],
    ]);
  });
});

describe("Sicherheit: wer darf (Orakel ohne Scope-Tabelle)", () => {
  /** Rolle in A → erwarteter Status je Route; `null`: nirgends Bearbeiter (Boden-Regel), `hidden`: nicht in A. */
  const EXPECTED: Record<string, { create: number; list: number; revokeOwn: number }> = {
    viewer: { create: 403, list: 403, revokeOwn: 403 },
    commenter: { create: 403, list: 403, revokeOwn: 403 },
    editor: { create: 201, list: 200, revokeOwn: 200 },
    projectAdmin: { create: 201, list: 200, revokeOwn: 200 },
    globalAdmin: { create: 201, list: 200, revokeOwn: 200 },
    bea: { create: 404, list: 404, revokeOwn: 404 },
    vera2: { create: 403, list: 403, revokeOwn: 403 },
  };

  test.each(Object.entries(EXPECTED))("%s", async (name, want) => {
    const s = await seed();
    const client = s.people[name as keyof Seed["people"]];
    const ownerLink = await link(s.people.editor2, s.anker.id);
    const create = await client.request("POST", "/share-links", { assetId: s.anker.id });
    const list = await client.request("GET", `/assets/${s.anker.id}/share-links`);
    // Ein Link des Menschen selbst, falls er anlegen darf; sonst einer von `eddi` (fremd).
    const target = create.status === 201 ? create.body.id : ownerLink.id;
    const revoke = await client.request("POST", `/share-links/${target}/revoke`);
    expect([create.status, list.status, revoke.status]).toEqual([
      want.create,
      want.list,
      want.revokeOwn,
    ]);
    for (const res of [create, list, revoke].filter((r) => r.status === 403)) {
      expect(res.body.error.code).toBe("insufficient_role");
    }
    if (want.create === 404) {
      expect(create.body).toEqual(ASSET_404);
      expect(list.body).toEqual(ASSET_404);
      expect(revoke.body).toEqual(LINK_404);
    }
  });

  test("nirgends Bearbeiter: 403 durch die Boden-Regel, auch bei unbekanntem Asset und Link", async () => {
    const s = await seed();
    const own = await link(s.people.editor, s.anker.id);
    for (const client of [s.people.nora, s.people.viewer, s.people.commenter]) {
      for (const [path, body] of [
        ["/share-links", { assetId: s.anker.id }],
        ["/share-links", { assetId: "gibts-nicht" }],
        ["/share-links", {}],
        [`/share-links/${own.id}/revoke`, {}],
        ["/share-links/gibts-nicht/revoke", {}],
      ] as const) {
        const res = await client.request("POST", path, body);
        expect([res.status, res.body.error.code], path).toEqual([403, "insufficient_role"]);
        expect(res.body.error.details.required).toBe("editor");
      }
    }
    // Die Liste hat die Pfadregel: nora sieht das Asset nicht (404), vera und conny sind darunter (403).
    expect((await s.people.nora.request("GET", `/assets/${s.anker.id}/share-links`)).body).toEqual(
      ASSET_404,
    );
  });

  test("dieselbe 404 für fremdes und unbekanntes Asset bzw. fremden und unbekannten Link; Reihenfolge Validierung, 404, 403", async () => {
    const s = await seed();
    const foreignLink = await link(s.people.bea, s.tresor.id);
    const ownLink = await link(s.people.editor, s.anker.id);
    const ed = s.people.editor;
    const foreign = await ed.request("POST", "/share-links", { assetId: s.tresor.id });
    const unknown = await ed.request("POST", "/share-links", { assetId: "gibts-nicht" });
    expect([foreign.status, foreign.body]).toEqual([404, ASSET_404]);
    expect([unknown.status, unknown.body]).toEqual([404, ASSET_404]);
    const foreignList = await ed.request("GET", `/assets/${s.tresor.id}/share-links`);
    const unknownList = await ed.request("GET", "/assets/gibts-nicht/share-links");
    expect([foreignList.status, foreignList.body]).toEqual([404, ASSET_404]);
    expect([unknownList.status, unknownList.body]).toEqual([404, ASSET_404]);
    const foreignRevoke = await ed.request("POST", `/share-links/${foreignLink.id}/revoke`);
    const unknownRevoke = await ed.request("POST", "/share-links/gibts-nicht/revoke");
    expect([foreignRevoke.status, foreignRevoke.body]).toEqual([404, LINK_404]);
    expect([unknownRevoke.status, unknownRevoke.body]).toEqual([404, LINK_404]);
    // Der fremde Link ist unberührt.
    const theirs = (await s.people.bea.request("GET", `/assets/${s.tresor.id}/share-links`)).body;
    expect(theirs.items[0]).toMatchObject({ id: foreignLink.id, state: "active" });

    // vera2: in A Betrachterin, in B Bearbeiterin (die Boden-Regel lässt sie durch).
    const vera2 = s.people.vera2;
    const invalid = await vera2.request("POST", "/share-links", { assetId: s.anker.id, label: 5 });
    expect(invalid.status).toBe(400);
    const hidden = await s
      .user("hanna", { projects: { [s.b.id]: "editor" } })
      .request("POST", "/share-links", { assetId: s.anker.id, expiresInDays: 7 });
    expect([hidden.status, hidden.body]).toEqual([404, ASSET_404]);
    const below = await vera2.request("POST", "/share-links", { assetId: s.anker.id });
    expect([below.status, below.body.error.code]).toEqual([403, "insufficient_role"]);
    const belowRevoke = await vera2.request("POST", `/share-links/${ownLink.id}/revoke`);
    expect([belowRevoke.status, belowRevoke.body.error.code]).toEqual([403, "insufficient_role"]);
    // Für den globalen Admin (sieht alles) ist ein unbekanntes Asset dieselbe 404.
    const admin = s.people.globalAdmin;
    expect((await admin.request("POST", "/share-links", { assetId: "gibts-nicht" })).body).toEqual(
      ASSET_404,
    );
    expect((await admin.request("GET", "/assets/gibts-nicht/share-links")).body).toEqual(ASSET_404);
    expect((await admin.request("POST", "/share-links/gibts-nicht/revoke")).body).toEqual(LINK_404);
  });
});

describe("widerrufen", () => {
  test("Ersteller, Projekt-Admin und globaler Admin dürfen; ein anderer Bearbeiter und ein herabgestufter Ersteller nicht", async () => {
    const s = await seed();
    const { editor, editor2, projectAdmin, globalAdmin } = s.people;
    const byPia = await link(editor, s.anker.id);
    const byRainer = await link(editor, s.anker.id);
    const byEd = await link(editor, s.anker.id);
    const other = await editor2.request("POST", `/share-links/${byEd.id}/revoke`);
    expect([other.status, other.body.error.code]).toEqual([403, "insufficient_role"]);
    expect(other.body.error.details).toEqual({ required: "project_admin", role: "editor" });
    // Er sieht den Link trotzdem in der Liste.
    const seen = (await editor2.request("GET", `/assets/${s.anker.id}/share-links`)).body;
    expect(seen.items.map((l: { id: string }) => l.id)).toContain(byEd.id);

    const pia = await projectAdmin.request("POST", `/share-links/${byPia.id}/revoke`);
    expect(pia.status).toBe(200);
    expect(pia.body).toMatchObject({
      id: byPia.id,
      state: "revoked",
      revokedBy: { id: projectAdmin.id, handle: "pia" },
      createdBy: { id: editor.id, handle: "ed" },
    });
    const rainer = await globalAdmin.request("POST", `/share-links/${byRainer.id}/revoke`);
    expect(rainer.body).toMatchObject({ state: "revoked", revokedBy: { handle: "rainer" } });

    // Der Ersteller, inzwischen Betrachter: nicht mehr.
    s.join(editor.id, s.a.id, "viewer");
    const demoted = await editor.request("POST", `/share-links/${byEd.id}/revoke`);
    expect([demoted.status, demoted.body.error.code]).toEqual([403, "insufficient_role"]);
    s.join(editor.id, s.a.id, "editor");
    const own = await editor.request("POST", `/share-links/${byEd.id}/revoke`);
    expect(own.status).toBe(200);
    expect(own.body).toMatchObject({ state: "revoked", revokedBy: { handle: "ed" } });
    expect(Object.keys(own.body).sort()).toEqual(
      [
        "createdAt",
        "createdBy",
        "expiresAt",
        "id",
        "label",
        "lastAccessedAt",
        "revokedAt",
        "revokedBy",
        "state",
        "version",
      ].sort(),
    );
  });

  test("ein zweiter Widerruf ändert revokedAt und revokedBy nicht und schreibt keine zweite Zeile", async () => {
    const s = await seed();
    const created = await link(s.people.editor, s.anker.id);
    const first = await s.people.editor.request("POST", `/share-links/${created.id}/revoke`);
    const rowsAfterFirst = auditRows(s).length;
    await new Promise((r) => setTimeout(r, 5));
    const second = await s.people.projectAdmin.request("POST", `/share-links/${created.id}/revoke`);
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(auditRows(s).length).toBe(rowsAfterFirst);
  });

  test("ruhender Link: suspended in der Liste, nach Rückgabe der Rolle wieder active", async () => {
    const s = await seed();
    const created = await link(s.people.editor, s.anker.id);
    removeMember(s.db, s.a.id, s.people.editor.id);
    const list = async () =>
      (await s.people.projectAdmin.request("GET", `/assets/${s.anker.id}/share-links`)).body.items;
    expect((await list())[0]).toMatchObject({ id: created.id, state: "suspended" });
    s.join(s.people.editor.id, s.a.id, "editor");
    expect((await list())[0]).toMatchObject({ id: created.id, state: "active" });
  });
});

describe("Audit", () => {
  test("je Anlegen und Widerruf genau eine Zeile; gescheitertes Anlegen keine und keinen Link", async () => {
    const s = await seed();
    const before = auditRows(s).length;
    expect(
      (await s.people.editor.request("POST", "/share-links", { assetId: s.empty.id })).status,
    ).toBe(422);
    expect(auditRows(s).length).toBe(before);
    const created = await link(s.people.editor, s.anker.id, { label: "Studio Foo" });
    await s.people.editor.request("POST", `/share-links/${created.id}/revoke`);
    const rows = auditRows(s).slice(before);
    expect(
      rows.map((r) => [r.action, r.actor_id, r.project_id, r.target_type, r.target_id]),
    ).toEqual([
      ["share_link.created", s.people.editor.id, s.a.id, "share_link", created.id],
      ["share_link.revoked", s.people.editor.id, s.a.id, "share_link", created.id],
    ]);
    expect(rows.map((r) => r.target_ref)).toEqual(["space-boys/anker", "space-boys/anker"]);
    expect(JSON.parse(rows[0]?.details ?? "")).toEqual({
      versionNumber: 1,
      expiresAt: created.expiresAt,
    });
    expect(JSON.parse(rows[1]?.details ?? "")).toEqual({});
    expect(
      (s.db.$client.prepare("SELECT count(*) AS n FROM share_links").get() as { n: number }).n,
    ).toBe(1);
  });
});

describe("Deaktivieren widerruft (über POST /accounts/{id}/disable)", () => {
  const states = async (s: Seed) =>
    (await s.people.globalAdmin.request("GET", `/assets/${s.anker.id}/share-links`)).body.items.map(
      (l: { id: string; state: string; revokedBy: { handle: string } | null }) => [
        l.id,
        l.state,
        l.revokedBy?.handle ?? null,
      ],
    );

  test("Admin-Session: alle aktiven Links des Menschen, revokedBy der Admin; Reaktivieren bringt sie nicht zurück", async () => {
    const s = await seed();
    const mine = await link(s.people.editor, s.anker.id);
    const done = await link(s.people.editor, s.anker.id);
    await s.people.editor.request("POST", `/share-links/${done.id}/revoke`);
    const theirs = await link(s.people.editor2, s.anker.id);
    const before = auditRows(s).length;
    const res = await s.people.globalAdmin.request(
      "POST",
      `/accounts/${s.people.editor.id}/disable`,
    );
    expect(res.status).toBe(200);
    expect(await states(s)).toEqual([
      [theirs.id, "active", null],
      [done.id, "revoked", "ed"],
      [mine.id, "revoked", "rainer"],
    ]);
    const rows = auditRows(s).slice(before);
    expect(rows.map((r) => [r.action, r.target_id])).toEqual([
      ["share_link.revoked", mine.id],
      ["user.disabled", s.people.editor.id],
    ]);
    expect(JSON.parse(rows[1]?.details ?? "")).toMatchObject({ revokedShareLinks: 1 });
    expect(
      (await s.people.globalAdmin.request("POST", `/accounts/${s.people.editor.id}/enable`)).status,
    ).toBe(200);
    expect((await states(s))[2]).toEqual([mine.id, "revoked", "rainer"]);
  });

  test("Admin-Token: revokedBy bleibt leer", async () => {
    const s = await seed();
    const mine = await link(s.people.editor, s.anker.id);
    expect((await s.api("POST", `/accounts/${s.people.editor.id}/disable`)).status).toBe(200);
    expect(await states(s)).toEqual([[mine.id, "revoked", null]]);
  });

  test("scheitert das Deaktivieren (letzter Admin), bleibt der Link aktiv", async () => {
    const s = await seed();
    const mine = await link(s.people.globalAdmin, s.anker.id);
    const res = await s.api("POST", `/accounts/${s.people.globalAdmin.id}/disable`);
    expect([res.status, res.body.error.code]).toEqual([409, "last_admin"]);
    expect(await states(s)).toEqual([[mine.id, "active", null]]);
  });
});

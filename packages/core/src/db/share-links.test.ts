// Gast-Links im Kern (F-76, ADR 0019): Tabelle, Anlegen, die Tabelle der Gültigkeit von `resolveShareLink` und `state`,
// Ruhen und Wiederaufleben, Widerruf (einzeln und beim Deaktivieren), `touchShareLink` und der Index der Suche.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asc } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vitest";
import { addHuman, addMember } from "../../test/humans.ts";
import { queryPlans } from "../../test/query-plan.ts";
import { type AuditContext, DomainError } from "../index.ts";
import { hashSecret } from "../secrets.ts";
import { createVersions } from "../versions.ts";
import {
  createAsset,
  createCandidateSet,
  createProject,
  createShareLink,
  type Db,
  getSharedView,
  getShareLink,
  listShareLinks,
  makeVersionCurrent,
  moveAsset,
  openDb,
  registerBlob,
  removeMember,
  resolveShareLink,
  revokeShareLink,
  revokeShareLinksOf,
  SHARED_RENDITION_KINDS,
  schema,
  setAssetArchived,
  setProjectArchived,
  setUserAdmin,
  setUserDisabled,
  sharedFile,
  sharedRendition,
  touchShareLink,
} from "./index.ts";

const DAY = 24 * 60 * 60 * 1000;
const audit: AuditContext = {
  auth: "session",
  actorId: null,
  tokenId: null,
  via: "direct",
  requestId: "req-212",
};

let db: Db;
const sql = () => db.$client;
const rows = () => db.select().from(schema.auditEvents).orderBy(asc(schema.auditEvents.id)).all();

beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-share-links-")), "data"));
});

function blob(content: string) {
  const sha256 = content.padEnd(64, "0").slice(0, 64);
  registerBlob(db, { sha256, size: content.length, mime: "image/png" });
  return sha256;
}
const version = () => ({ files: [{ path: "a.png", sha256: blob("ab"), role: "main" as const }] });

/** Projekte `space-boys` und `ziel`, Asset `anker` mit einer Version in `space-boys`, `ed` Bearbeiter dort. */
function fixture() {
  const project = createProject(db, { name: "Space Boys" });
  const other = createProject(db, { name: "Ziel" });
  const { asset } = createVersions(db, {
    kind: "asset",
    asset: { project: project.id, name: "Anker" },
    version: version(),
  });
  const ed = addHuman(db, "ed");
  addMember(db, project.id, ed, "editor");
  return { project, other, asset, ed };
}

const expectDomain = (run: () => unknown, code: DomainError["code"]) => {
  try {
    run();
  } catch (err) {
    expect(err).toBeInstanceOf(DomainError);
    expect((err as DomainError).code).toBe(code);
    return;
  }
  throw new Error(`kein DomainError ${code}`);
};

/** Inhalt aller Tabellen als Text, um nach dem Klartext eines Tokens zu suchen. */
const dump = () => {
  const tables = sql().prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
    name: string;
  }[];
  return JSON.stringify(tables.map(({ name }) => sql().prepare(`SELECT * FROM "${name}"`).all()));
};

describe("Tabelle", () => {
  test("Spalten und der eindeutige Index auf token_sha256", () => {
    const columns = (sql().prepare("PRAGMA table_info(share_links)").all() as { name: string }[])
      .map((c) => c.name)
      .sort();
    expect(columns).toEqual(
      [
        "id",
        "token_sha256",
        "asset_id",
        "version_id",
        "label",
        "created_by",
        "expires_at",
        "revoked_at",
        "revoked_by",
        "last_accessed_at",
        "created_at",
      ].sort(),
    );
    const indexes = sql()
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'share_links' AND sql IS NOT NULL ORDER BY name",
      )
      .all() as { name: string; sql: string }[];
    expect(indexes.map((i) => i.name)).toEqual([
      "share_links_asset",
      "share_links_token_sha256_unique",
    ]);
    expect(indexes[1]?.sql).toMatch(/^CREATE UNIQUE INDEX .*\(`token_sha256`\)$/);
    expect(indexes[0]?.sql).toMatch(/\(`asset_id`,`created_at`\)$/);
    // Fremdschlüssel ohne Kaskade.
    const fks = sql().prepare("PRAGMA foreign_key_list(share_links)").all() as {
      table: string;
      from: string;
      on_delete: string;
    }[];
    expect(fks.map((f) => `${f.from}->${f.table}:${f.on_delete}`).sort()).toEqual([
      "asset_id->assets:NO ACTION",
      "created_by->users:NO ACTION",
      "revoked_by->users:NO ACTION",
      "version_id->versions:NO ACTION",
    ]);
  });
});

describe("anlegen", () => {
  test("Token 43 Zeichen base64url ohne Präfix, nur der Hash gespeichert, Standard 7 Tage, aktuelle Version", () => {
    const { asset, ed, project } = fixture();
    const now = new Date("2030-01-01T00:00:00Z");
    const { token, shareLink } = createShareLink(
      db,
      { assetId: asset.id, createdBy: ed.id, label: "  Studio Foo  " },
      now,
      { ...audit, actorId: ed.id },
    );
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(shareLink).toMatchObject({
      assetId: asset.id,
      projectId: project.id,
      label: "Studio Foo",
      version: 1,
      createdBy: { id: ed.id, handle: "ed", kind: "human" },
      revokedAt: null,
      revokedBy: null,
      lastAccessedAt: null,
      state: "active",
    });
    expect(shareLink.expiresAt.getTime() - now.getTime()).toBe(7 * DAY);
    expect(shareLink.createdAt).toEqual(now);
    expect(dump()).not.toContain(token);
    expect(sql().prepare("SELECT token_sha256 FROM share_links").get()).toEqual({
      token_sha256: hashSecret(token),
    });
    // Audit: eine Zeile mit Version und Ablauf, nie Token oder Etikett.
    const [row, ...more] = rows();
    expect(more).toEqual([]);
    expect(row).toMatchObject({
      action: "share_link.created",
      actorId: ed.id,
      projectId: project.id,
      targetType: "share_link",
      targetId: shareLink.id,
      targetRef: "space-boys/anker",
      details: { versionNumber: 1, expiresAt: shareLink.expiresAt.toISOString() },
    });
    expect(JSON.stringify(rows())).not.toContain("Studio Foo");
  });

  test("gewählte Version und Laufzeit; 1 und 90 Tage sind erlaubt", () => {
    const { asset, ed } = fixture();
    createVersions(db, { kind: "version", assetId: asset.id, version: version() });
    const now = new Date();
    const first = createShareLink(db, { assetId: asset.id, createdBy: ed.id, version: 1 }, now);
    expect(first.shareLink.version).toBe(1);
    const short = createShareLink(
      db,
      { assetId: asset.id, createdBy: ed.id, expiresInDays: 1 },
      now,
    );
    expect(short.shareLink.version).toBe(2);
    expect(short.shareLink.expiresAt.getTime() - now.getTime()).toBe(DAY);
    const long = createShareLink(
      db,
      { assetId: asset.id, createdBy: ed.id, expiresInDays: 90 },
      now,
    );
    expect(long.shareLink.expiresAt.getTime() - now.getTime()).toBe(90 * DAY);
  });

  test("Fehler: Laufzeit, Etikett, Ersteller, unbekannt, Kandidaten-Set, ohne Version, archiviert; dann weder Link noch Zeile", () => {
    const { asset, ed, project } = fixture();
    const input = { assetId: asset.id, createdBy: ed.id };
    for (const expiresInDays of [0, 91, 1.5, -1, Number.NaN]) {
      expectDomain(
        () => createShareLink(db, { ...input, expiresInDays }, undefined, audit),
        "invalid",
      );
    }
    expectDomain(
      () => createShareLink(db, { ...input, label: "x".repeat(101) }, undefined, audit),
      "invalid",
    );
    // 100 Zeichen nach dem Trimmen gehen.
    expect(
      createShareLink(db, { ...input, label: ` ${"x".repeat(100)} ` }).shareLink.label,
    ).toHaveLength(100);
    sql().prepare("DELETE FROM share_links").run();

    const agent = addHuman(db, "comfy-bot", { kind: "agent" });
    const disabled = addHuman(db, "weg", { disabled: true });
    for (const createdBy of [agent.id, disabled.id, "gibts-nicht"]) {
      expectDomain(() => createShareLink(db, { ...input, createdBy }, undefined, audit), "invalid");
    }
    expectDomain(
      () => createShareLink(db, { ...input, assetId: "gibts-nicht" }, undefined, audit),
      "not_found",
    );
    expectDomain(
      () => createShareLink(db, { ...input, version: 2 }, undefined, audit),
      "not_found",
    );
    const set = createCandidateSet(db, { project: project.id, name: "Lauf" });
    createVersions(db, { kind: "candidates", setId: set.id, candidates: [version()] });
    expectDomain(
      () => createShareLink(db, { ...input, assetId: set.id }, undefined, audit),
      "invalid",
    );
    const empty = createAsset(db, { project: project.id, name: "Leer" });
    expectDomain(
      () => createShareLink(db, { ...input, assetId: empty.id }, undefined, audit),
      "invalid",
    );
    setAssetArchived(db, asset.id, true);
    expectDomain(() => createShareLink(db, input, undefined, audit), "conflict");
    setAssetArchived(db, asset.id, false);
    setProjectArchived(db, project.id, true);
    expectDomain(() => createShareLink(db, input, undefined, audit), "conflict");

    expect(sql().prepare("SELECT count(*) AS n FROM share_links").get()).toEqual({ n: 0 });
    expect(rows().filter((r) => r.action.startsWith("share_link."))).toEqual([]);
  });

  test("die Version ist eingefroren: neue Versionen und make-current ändern sie nicht", () => {
    const { asset, ed } = fixture();
    const { token, shareLink } = createShareLink(db, { assetId: asset.id, createdBy: ed.id });
    createVersions(db, { kind: "version", assetId: asset.id, version: version() });
    expect(getShareLink(db, shareLink.id).version).toBe(1);
    makeVersionCurrent(db, asset.id, 2);
    makeVersionCurrent(db, asset.id, 1);
    makeVersionCurrent(db, asset.id, 2);
    expect(getShareLink(db, shareLink.id).version).toBe(1);
    expect(resolveShareLink(db, token)?.versionNumber).toBe(1);
  });
});

describe("Gültigkeit: resolveShareLink und state", () => {
  type Case = {
    name: string;
    /** Bereitet den Fall vor; liefert das Token, das geprüft wird, und optional die Uhr. */
    prepare: (
      f: ReturnType<typeof fixture> & { link: { token: string; id: string } },
    ) => { token?: string; now?: Date } | undefined;
    state: "active" | "expired" | "revoked" | "suspended" | null;
  };
  const CASES: Case[] = [
    { name: "aktiv", prepare: () => {}, state: "active" },
    { name: "unbekannt", prepare: () => ({ token: "x".repeat(43) }), state: null },
    { name: "leer", prepare: () => ({ token: "" }), state: null },
    {
      name: "abgelaufen genau jetzt",
      prepare: ({ link }) => ({ now: getShareLink(db, link.id).expiresAt }),
      state: "expired",
    },
    {
      name: "abgelaufen danach",
      prepare: ({ link }) => ({
        now: new Date(getShareLink(db, link.id).expiresAt.getTime() + 1),
      }),
      state: "expired",
    },
    {
      name: "widerrufen",
      prepare: ({ link, ed }) => void revokeShareLink(db, link.id, ed.id),
      state: "revoked",
    },
    {
      name: "widerrufen und abgelaufen: widerrufen geht vor",
      prepare: ({ link, ed }) => {
        revokeShareLink(db, link.id, ed.id);
        return { now: new Date(Date.now() + 100 * DAY) };
      },
      state: "revoked",
    },
    {
      name: "Ersteller deaktiviert (direkt geschrieben)",
      prepare: ({ ed }) =>
        void sql().prepare("UPDATE users SET disabled_at = ? WHERE id = ?").run(Date.now(), ed.id),
      state: "suspended",
    },
    {
      name: "Ersteller ohne Mitgliedschaft",
      prepare: ({ ed, project }) => void removeMember(db, project.id, ed.id),
      state: "suspended",
    },
    {
      name: "Ersteller Betrachter",
      prepare: ({ ed, project }) => void addMember(db, project.id, ed, "viewer"),
      state: "suspended",
    },
    {
      name: "Ersteller Kommentator",
      prepare: ({ ed, project }) => void addMember(db, project.id, ed, "commenter"),
      state: "suspended",
    },
    {
      name: "Ersteller Projekt-Admin",
      prepare: ({ ed, project }) => void addMember(db, project.id, ed, "project_admin"),
      state: "active",
    },
    {
      name: "Asset archiviert",
      prepare: ({ asset }) => void setAssetArchived(db, asset.id, true),
      state: "suspended",
    },
    {
      name: "Projekt archiviert",
      prepare: ({ project }) => void setProjectArchived(db, project.id, true),
      state: "suspended",
    },
    {
      name: "Asset in ein Projekt ohne Rolle des Erstellers verschoben",
      prepare: ({ asset, other }) => void moveAsset(db, asset.id, other.id),
      state: "suspended",
    },
    {
      name: "Kandidaten-Set (Zeile direkt gebaut)",
      prepare: ({ link }) =>
        void sql()
          .prepare(
            "UPDATE assets SET kind = 'candidate_set' WHERE id = (SELECT asset_id FROM share_links WHERE id = ?)",
          )
          .run(link.id),
      state: "suspended",
    },
    {
      name: "Version gehört nicht zum Asset (Zeile direkt gebaut)",
      prepare: ({ link, project }) => {
        const { asset: boje } = createVersions(db, {
          kind: "asset",
          asset: { project: project.id, name: "Boje" },
          version: version(),
        });
        sql()
          .prepare(
            "UPDATE share_links SET version_id = (SELECT id FROM versions WHERE asset_id = ?) WHERE id = ?",
          )
          .run(boje.id, link.id);
      },
      state: "suspended",
    },
    {
      name: "Agent als Ersteller (Zeile direkt gebaut)",
      prepare: ({ link }) => {
        const bot = addHuman(db, "comfy-bot", { kind: "agent" });
        sql().prepare("UPDATE share_links SET created_by = ? WHERE id = ?").run(bot.id, link.id);
      },
      state: "suspended",
    },
  ];

  test.each(CASES.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    const f = fixture();
    const created = createShareLink(db, { assetId: f.asset.id, createdBy: f.ed.id });
    const link = { token: created.token, id: created.shareLink.id };
    const { token = link.token, now = new Date() } = c.prepare({ ...f, link }) ?? {};
    const resolved = resolveShareLink(db, token, now);
    const state = getShareLink(db, link.id, now).state;
    if (c.state === null) {
      expect(resolved).toBeUndefined();
      // Die Zeile selbst ist unberührt aktiv: Nur das Token passt nicht.
      expect(state).toBe("active");
      return;
    }
    expect(state).toBe(c.state);
    // Nie verschiedener Meinung: gültig genau bei `active`.
    expect(resolved !== undefined).toBe(state === "active");
    expect(listShareLinks(db, f.asset.id, now).map((l) => l.state)).toEqual([state]);
    if (resolved) {
      expect(resolved).toEqual({
        id: link.id,
        assetId: f.asset.id,
        versionId: expect.any(String),
        versionNumber: 1,
        projectId: f.project.id,
        expiresAt: getShareLink(db, link.id).expiresAt,
        lastAccessedAt: null,
      });
    }
  });

  test("ein sehr langes Token ist einfach unbekannt", () => {
    fixture();
    expect(resolveShareLink(db, "a".repeat(10_000))).toBeUndefined();
  });
});

describe("Ruhen und Wiederaufleben (fail closed)", () => {
  test("Rolle verloren und zurück: suspended, dann wieder active; nichts wird gespeichert", () => {
    const { asset, ed, project } = fixture();
    const { token, shareLink } = createShareLink(db, { assetId: asset.id, createdBy: ed.id });
    const before = sql().prepare("SELECT * FROM share_links").get();
    removeMember(db, project.id, ed.id);
    expect(getShareLink(db, shareLink.id).state).toBe("suspended");
    expect(resolveShareLink(db, token)).toBeUndefined();
    addMember(db, project.id, ed, "viewer");
    expect(resolveShareLink(db, token)).toBeUndefined();
    addMember(db, project.id, ed, "editor");
    expect(getShareLink(db, shareLink.id).state).toBe("active");
    expect(resolveShareLink(db, token)).toBeDefined();
    expect(sql().prepare("SELECT * FROM share_links").get()).toEqual(before);
  });

  test("globaler Admin als Ersteller gilt ohne Mitgliedschaft; ohne Admin-Recht nur noch mit Mitgliedschaft", () => {
    const { asset, project } = fixture();
    const rainer = addHuman(db, "rainer", { isAdmin: true });
    // Ein zweiter Admin mit Passwort, damit das Herabstufen nicht an `last_admin` scheitert.
    const other = addHuman(db, "otto", { isAdmin: true });
    sql().prepare("UPDATE users SET password_hash = 'x' WHERE id = ?").run(other.id);
    const { token } = createShareLink(db, { assetId: asset.id, createdBy: rainer.id });
    expect(resolveShareLink(db, token)).toBeDefined();
    setUserAdmin(db, rainer.id, false);
    expect(resolveShareLink(db, token)).toBeUndefined();
    addMember(db, project.id, rainer, "editor");
    expect(resolveShareLink(db, token)).toBeDefined();
  });

  test("Verschieben: ohne Rolle im Ziel suspended, mit Bearbeiter im Ziel active; Projekt der Liste folgt dem Asset", () => {
    const { asset, ed, other, project } = fixture();
    const { token, shareLink } = createShareLink(db, { assetId: asset.id, createdBy: ed.id });
    moveAsset(db, asset.id, other.id);
    expect(getShareLink(db, shareLink.id)).toMatchObject({
      state: "suspended",
      projectId: other.id,
    });
    addMember(db, other.id, ed, "editor");
    expect(getShareLink(db, shareLink.id).state).toBe("active");
    expect(resolveShareLink(db, token)?.projectId).toBe(other.id);
    moveAsset(db, asset.id, project.id);
    expect(resolveShareLink(db, token)?.projectId).toBe(project.id);
  });

  test("Archivieren und Wiederherstellen von Asset und Projekt", () => {
    const { asset, ed, project } = fixture();
    const { token } = createShareLink(db, { assetId: asset.id, createdBy: ed.id });
    setAssetArchived(db, asset.id, true);
    expect(resolveShareLink(db, token)).toBeUndefined();
    setAssetArchived(db, asset.id, false);
    expect(resolveShareLink(db, token)).toBeDefined();
    setProjectArchived(db, project.id, true);
    expect(resolveShareLink(db, token)).toBeUndefined();
    setProjectArchived(db, project.id, false);
    expect(resolveShareLink(db, token)).toBeDefined();
  });
});

describe("Liste und Widerruf", () => {
  test("Liste: neueste zuerst, alle Zustände, nie Token oder Hash", () => {
    const { asset, ed } = fixture();
    const now = Date.now();
    const a = createShareLink(db, { assetId: asset.id, createdBy: ed.id }, new Date(now - 3000));
    const b = createShareLink(db, { assetId: asset.id, createdBy: ed.id }, new Date(now - 2000));
    const c = createShareLink(
      db,
      { assetId: asset.id, createdBy: ed.id, expiresInDays: 1 },
      new Date(now - 2 * DAY),
    );
    revokeShareLink(db, a.shareLink.id, ed.id);
    const list = listShareLinks(db, asset.id);
    expect(list.map((l) => [l.id, l.state])).toEqual([
      [b.shareLink.id, "active"],
      [a.shareLink.id, "revoked"],
      [c.shareLink.id, "expired"],
    ]);
    const text = JSON.stringify(list);
    for (const { token } of [a, b, c]) {
      expect(text).not.toContain(token);
      expect(text).not.toContain(hashSecret(token));
    }
    expect(listShareLinks(db, "gibts-nicht")).toEqual([]);
  });

  test("ein zweiter Widerruf ändert nichts und schreibt keine zweite Zeile", () => {
    const { asset, ed } = fixture();
    const other = addHuman(db, "pia");
    const { token, shareLink } = createShareLink(db, { assetId: asset.id, createdBy: ed.id });
    const at = new Date("2030-01-01T00:00:00Z");
    const first = revokeShareLink(db, shareLink.id, ed.id, at, audit);
    expect(first).toMatchObject({ state: "revoked", revokedAt: at, revokedBy: { id: ed.id } });
    const again = revokeShareLink(db, shareLink.id, other.id, new Date(), audit);
    expect(again).toEqual(first);
    expect(rows().map((r) => r.action)).toEqual(["share_link.revoked"]);
    expect(rows()[0]).toMatchObject({
      targetType: "share_link",
      targetId: shareLink.id,
      targetRef: "space-boys/anker",
      details: {},
    });
    expect(resolveShareLink(db, token)).toBeUndefined();
    expectDomain(() => revokeShareLink(db, "gibts-nicht", ed.id), "not_found");
  });
});

describe("Deaktivieren widerruft", () => {
  /** `ed` mit einem aktiven, einem ruhenden, einem abgelaufenen und einem widerrufenen Link; `pia` mit einem aktiven. */
  function links() {
    const f = fixture();
    const admin = addHuman(db, "rainer", { isAdmin: true });
    sql().prepare("UPDATE users SET password_hash = 'x' WHERE id = ?").run(admin.id);
    const pia = addHuman(db, "pia");
    addMember(db, f.project.id, pia, "editor");
    const { asset: boje } = createVersions(db, {
      kind: "asset",
      asset: { project: f.project.id, name: "Boje" },
      version: version(),
    });
    const make = (createdBy: string, assetId = f.asset.id, now = new Date()) =>
      createShareLink(db, { assetId, createdBy, expiresInDays: 1 }, now);
    const active = make(f.ed.id);
    const resting = make(f.ed.id, boje.id);
    setAssetArchived(db, boje.id, true);
    const expired = make(f.ed.id, f.asset.id, new Date(Date.now() - 2 * DAY));
    const revoked = make(f.ed.id);
    revokeShareLink(db, revoked.shareLink.id, f.ed.id);
    const piaLink = make(pia.id);
    return { ...f, admin, pia, active, resting, expired, revoked, piaLink };
  }
  const row = (id: string) =>
    sql().prepare("SELECT revoked_at, revoked_by FROM share_links WHERE id = ?").get(id) as {
      revoked_at: number | null;
      revoked_by: string | null;
    };

  test("alle aktiven und ruhenden Links des Menschen, mit dem Admin als revoked_by und je Link einer Zeile; Reaktivieren bringt nichts zurück", () => {
    const l = links();
    const untouched = [l.expired, l.revoked, l.piaLink].map((x) => row(x.shareLink.id));
    const before = rows().length;
    setUserDisabled(db, l.ed.id, "human", true, l.admin.id, { ...audit, actorId: l.admin.id });
    for (const x of [l.active, l.resting]) {
      expect(row(x.shareLink.id)).toMatchObject({ revoked_by: l.admin.id });
      expect(row(x.shareLink.id).revoked_at).not.toBeNull();
    }
    expect([l.expired, l.revoked, l.piaLink].map((x) => row(x.shareLink.id))).toEqual(untouched);
    const written = rows().slice(before);
    expect(written.map((r) => [r.action, r.targetId])).toEqual([
      ["share_link.revoked", l.active.shareLink.id],
      ["share_link.revoked", l.resting.shareLink.id],
      ["user.disabled", l.ed.id],
    ]);
    expect(written.every((r) => r.actorId === l.admin.id)).toBe(true);
    expect(written[2]?.details).toEqual({
      kind: "human",
      endedSessions: 0,
      revokedLinks: 0,
      revokedShareLinks: 2,
    });

    setUserDisabled(db, l.ed.id, "human", false, l.admin.id);
    setAssetArchived(db, l.resting.shareLink.assetId, false);
    for (const x of [l.active, l.resting]) {
      expect(getShareLink(db, x.shareLink.id).state).toBe("revoked");
      expect(resolveShareLink(db, x.token)).toBeUndefined();
    }
    expect(resolveShareLink(db, l.piaLink.token)).toBeDefined();
  });

  test("beim Admin-Token bleibt revoked_by leer", () => {
    const l = links();
    setUserDisabled(db, l.ed.id, "human", true, null);
    expect(row(l.active.shareLink.id)).toMatchObject({ revoked_by: null });
    expect(row(l.active.shareLink.id).revoked_at).not.toBeNull();
  });

  test("scheitert das Deaktivieren (last_admin), bleibt jeder Link unverändert", () => {
    const { asset } = fixture();
    const rainer = addHuman(db, "rainer", { isAdmin: true });
    sql().prepare("UPDATE users SET password_hash = 'x' WHERE id = ?").run(rainer.id);
    const { token } = createShareLink(db, { assetId: asset.id, createdBy: rainer.id });
    const before = sql().prepare("SELECT * FROM share_links").all();
    expect(() => setUserDisabled(db, rainer.id, "human", true, null, audit)).toThrow(
      "keinen aktiven Admin",
    );
    expect(sql().prepare("SELECT * FROM share_links").all()).toEqual(before);
    expect(rows()).toEqual([]);
    expect(resolveShareLink(db, token)).toBeDefined();
  });

  test("revokeShareLinksOf zählt nur offene Links; ohne Links 0", () => {
    const l = links();
    expect(revokeShareLinksOf(db, l.admin.id, null)).toBe(0);
    expect(revokeShareLinksOf(db, l.ed.id, l.admin.id)).toBe(2);
    expect(revokeShareLinksOf(db, l.ed.id, l.admin.id)).toBe(0);
  });

  test("Agenten: Deaktivieren schreibt revokedShareLinks 0", () => {
    const bot = addHuman(db, "comfy-bot", { kind: "agent" });
    setUserDisabled(db, bot.id, "agent", true, null, audit);
    expect(rows()[0]?.details).toEqual({
      kind: "agent",
      endedSessions: 0,
      revokedLinks: 0,
      revokedShareLinks: 0,
    });
  });
});

describe("touchShareLink", () => {
  test("schreibt beim ersten Aufruf, innerhalb einer Minute nicht, danach wieder", () => {
    const { asset, ed } = fixture();
    const { shareLink } = createShareLink(db, { assetId: asset.id, createdBy: ed.id });
    const t0 = new Date("2030-01-01T00:00:00Z");
    const last = () => getShareLink(db, shareLink.id).lastAccessedAt;
    expect(touchShareLink(db, shareLink.id, t0)).toBe(true);
    expect(last()).toEqual(t0);
    expect(touchShareLink(db, shareLink.id, new Date(t0.getTime() + 59_999))).toBe(false);
    expect(last()).toEqual(t0);
    const t1 = new Date(t0.getTime() + 60_000);
    expect(touchShareLink(db, shareLink.id, t1)).toBe(true);
    expect(last()).toEqual(t1);
    expect(touchShareLink(db, "gibts-nicht", t1)).toBe(false);
  });
});

describe("Index", () => {
  test("die Suche nach dem Hash benutzt den eindeutigen Index, kein Scan", () => {
    const { asset, ed } = fixture();
    const { token } = createShareLink(db, { assetId: asset.id, createdBy: ed.id });
    const plans = queryPlans(db, /"share_links"/, () => resolveShareLink(db, token));
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatch(/SEARCH share_links USING INDEX share_links_token_sha256_unique/);
    expect(plans[0]).not.toMatch(/SCAN share_links/);
  });

  test("die Liste eines Assets benutzt den Index share_links_asset", () => {
    const { asset } = fixture();
    const plans = queryPlans(db, /"share_links"/, () => listShareLinks(db, asset.id));
    expect(plans[0]).toMatch(/USING INDEX share_links_asset/);
  });
});

describe("Gastsicht: was Gäste sehen und abrufen (#213)", () => {
  let counter = 0;
  /** Ein Blob mit eindeutigem SHA-256 und dem MIME-Typ `mime`. */
  const blobOf = (mime: string) => {
    counter += 1;
    const sha256 = counter.toString(16).padStart(64, "f");
    registerBlob(db, { sha256, size: counter, mime });
    return sha256;
  };
  /** Ein Asset mit Hauptdatei `main`, Extra-Dateien und Renditions; dazu ein gültiger Link. */
  function shared(
    main: { path: string; mime: string },
    extras: { path: string; mime: string }[] = [],
    kinds: string[] = [],
  ) {
    const project = createProject(db, { name: `Projekt ${counter}` });
    const ed = addHuman(db, `ed${counter}`);
    addMember(db, project.id, ed, "editor");
    const files = [
      { path: main.path, sha256: blobOf(main.mime), role: "main" as const },
      ...extras.map((e) => ({ path: e.path, sha256: blobOf(e.mime), role: "extra" as const })),
    ];
    const renditions = kinds.map((kind) => ({ kind, sha256: blobOf("image/png") }));
    const { asset } = createVersions(db, {
      kind: "asset",
      asset: { project: project.id, name: `Geteilt ${counter}` },
      version: { files, renditions },
    });
    const { token } = createShareLink(db, { assetId: asset.id, createdBy: ed.id });
    const link = resolveShareLink(db, token);
    if (!link) throw new Error("Link gilt nicht");
    return { link, files, renditions, asset };
  }

  test("zugelassen sind thumb-1024 und preview-glb", () => {
    expect([...SHARED_RENDITION_KINDS].sort()).toEqual(["preview-glb", "thumb-1024"]);
  });

  test("Bild mit workflow.json als Extra: nur die Hauptdatei; Renditions nur die zugelassenen Arten", () => {
    const kinds = ["thumb-1024", "preview-glb", "thumb-256", "workflow-json", "prompt-txt"];
    const { link, files, renditions } = shared(
      { path: "bild.png", mime: "image/png" },
      [{ path: "workflow.json", mime: "application/json" }],
      kinds,
    );
    expect(sharedFile(db, link, "bild.png")).toMatchObject({
      path: "bild.png",
      sha256: files[0]?.sha256,
      mime: "image/png",
    });
    expect(sharedFile(db, link, "workflow.json")).toBeUndefined();
    expect(sharedFile(db, link, "gibts-nicht.png")).toBeUndefined();
    for (const kind of ["thumb-256", "workflow-json", "prompt-txt", "gibts-nicht"]) {
      expect(sharedRendition(db, link, kind), kind).toBeUndefined();
    }
    expect(sharedRendition(db, link, "thumb-1024")?.sha256).toBe(renditions[0]?.sha256);
    expect(sharedRendition(db, link, "preview-glb")?.sha256).toBe(renditions[1]?.sha256);

    const view = getSharedView(db, link);
    expect(view?.version.renditions.map((r) => r.kind)).toEqual(["preview-glb", "thumb-1024"]);
    expect(view?.version.file).toEqual({
      path: "bild.png",
      size: expect.any(Number),
      mime: "image/png",
    });
    expect(JSON.stringify(view)).not.toMatch(/workflow|prompt|thumb-256|[0-9a-f]{64}/);
  });

  test(".glb mit Extra-Datei: die Extra-Datei nicht; .gltf: Buffer und Texturen ja", () => {
    const glb = shared({ path: "rumpf.glb", mime: "application/octet-stream" }, [
      { path: "textur.png", mime: "image/png" },
    ]);
    expect(sharedFile(db, glb.link, "rumpf.glb")).toBeDefined();
    expect(sharedFile(db, glb.link, "textur.png")).toBeUndefined();

    const gltf = shared({ path: "model.gltf", mime: "model/gltf+json" }, [
      { path: "buffer.bin", mime: "application/octet-stream" },
      { path: "textures/hull.png", mime: "image/png" },
    ]);
    for (const path of ["model.gltf", "buffer.bin", "textures/hull.png"]) {
      expect(sharedFile(db, gltf.link, path)?.path, path).toBe(path);
    }
    expect(sharedFile(db, gltf.link, "textures/../buffer.bin")).toBeUndefined();
    // Die DTO nennt nur die Hauptdatei.
    expect(getSharedView(db, gltf.link)?.version.file.path).toBe("model.gltf");
  });

  test("keine Datei einer anderen Version oder eines anderen Assets", () => {
    const a = shared({ path: "a.png", mime: "image/png" });
    const b = shared({ path: "b.png", mime: "image/png" });
    createVersions(db, {
      kind: "version",
      assetId: a.asset.id,
      version: { files: [{ path: "neu.png", sha256: blobOf("image/png"), role: "main" }] },
    });
    expect(sharedFile(db, a.link, "neu.png")).toBeUndefined();
    expect(sharedFile(db, a.link, "b.png")).toBeUndefined();
    expect(sharedFile(db, b.link, "a.png")).toBeUndefined();
    expect(getSharedView(db, a.link)?.version).toMatchObject({
      number: 1,
      file: { path: "a.png" },
    });
  });

  test("ohne Renditions ist die Liste leer", () => {
    const { link } = shared({ path: "notiz.md", mime: "text/markdown" });
    expect(getSharedView(db, link)?.version.renditions).toEqual([]);
  });

  test("Maße aus metadata: nur geprüfte Zahlen, nur bei Bild bzw. Modell", () => {
    const image = shared({ path: "bild.png", mime: "image/png" });
    const model = shared({ path: "rumpf.glb", mime: "model/gltf-binary" });
    const text = shared({ path: "notiz.md", mime: "text/markdown" });
    const viewOf = (target: typeof image, metadata: unknown) => {
      sql()
        .prepare("UPDATE versions SET metadata = ? WHERE id = ?")
        .run(
          typeof metadata === "string" ? metadata : JSON.stringify(metadata),
          target.link.versionId,
        );
      return getSharedView(db, target.link)?.version;
    };

    expect(
      viewOf(image, { auto: { image: { width: 640, height: 480, format: "png", icc: "x" } } })
        ?.image,
    ).toEqual({ width: 640, height: 480 });
    for (const bad of [
      { width: "640", height: 480 },
      { width: true, height: 480 },
      { width: 0, height: 480 },
      { width: -1, height: 480 },
      { width: 640 },
      { width: [640], height: 480 },
      { width: { v: 1 }, height: 480 },
    ]) {
      expect(viewOf(image, { auto: { image: bad } })?.image, JSON.stringify(bad)).toBeUndefined();
    }
    // Kein JSON nach RFC 8259 (NaN) und Zahlen außerhalb von double: kein Maß.
    expect(viewOf(image, '{"auto":{"image":{"width":NaN,"height":5}}}')?.image).toBeUndefined();
    expect(viewOf(image, '{"auto":{"image":{"width":1e999,"height":5}}}')?.image).toBeUndefined();
    // Text: auch mit Maßen weder `image` noch `model`.
    const textView = viewOf(text, {
      auto: { image: { width: 1, height: 1 }, model: { triangles: 3 } },
    });
    expect(textView).not.toHaveProperty("image");
    expect(textView).not.toHaveProperty("model");

    expect(
      viewOf(model, {
        auto: {
          model: {
            triangles: 12,
            boundingBox: { size: [1, 2, 0.5], min: [0] },
            source: "preview-glb",
          },
        },
      })?.model,
    ).toEqual({ triangles: 12, size: [1, 2, 0.5], fromPreview: true });
    expect(viewOf(model, { auto: { model: { triangles: 12, source: "main" } } })?.model).toEqual({
      triangles: 12,
      fromPreview: false,
    });
    expect(
      viewOf(model, { auto: { model: { boundingBox: { size: [1, 2, 3] }, source: true } } })?.model,
    ).toEqual({ size: [1, 2, 3], fromPreview: false });
    for (const size of [[1, 2], [1, 2, 3, 4], [1, "2", 3], "1,2,3", null]) {
      expect(
        viewOf(model, { auto: { model: { boundingBox: { size } } } })?.model,
        JSON.stringify(size),
      ).toBeUndefined();
    }
    expect(
      viewOf(model, { auto: { model: { triangles: "12", source: "preview-glb" } } })?.model,
    ).toBeUndefined();
    expect(viewOf(model, {})?.model).toBeUndefined();
  });

  test("OBJ/STL: Ausrichtung und Einheit aus metadata.model, Maße in Meter mit Y oben umgerechnet (#286)", () => {
    const obj = shared({ path: "miniatur.obj", mime: "application/octet-stream" }, [
      { path: "miniatur.mtl", mime: "text/plain" },
    ]);
    const viewOf = (metadata: unknown) => {
      sql()
        .prepare("UPDATE versions SET metadata = ? WHERE id = ?")
        .run(JSON.stringify(metadata), obj.link.versionId);
      return getSharedView(db, obj.link)?.version.model;
    };
    const auto = {
      model: {
        triangles: 12,
        boundingBox: { size: [20, 16, 41.3] },
        source: "obj",
        unitAssumed: true,
      },
    };
    const model = viewOf({ auto, model: { up: "z", unit: "mm" }, farbe: "rot" });
    expect(model).toMatchObject({ triangles: 12, fromPreview: false, up: "z", unit: "mm" });
    expect(model?.size?.[0]).toBeCloseTo(0.02, 10);
    expect(model?.size?.[1]).toBeCloseTo(0.0413, 10);
    expect(model?.size?.[2]).toBeCloseTo(0.016, 10);
    // Ohne (gültige) Angabe: Y oben, Meter; ein Feld allein gilt mit dem Standard des anderen.
    expect(viewOf({ auto })).toEqual({
      triangles: 12,
      size: [20, 16, 41.3],
      fromPreview: false,
      up: "y",
      unit: "m",
    });
    expect(viewOf({ auto, model: "sdxl" })).toMatchObject({ up: "y", unit: "m" });
    expect(viewOf({ auto, model: { up: 7, unit: "cm" } })).toMatchObject({ up: "y", unit: "cm" });
    // Auch ohne Kennzahlen (Job läuft noch): Ausrichtung, damit der Viewer das Modell richtig hinstellt.
    expect(viewOf({ model: { up: "z" } })).toEqual({ fromPreview: false, up: "z", unit: "m" });
    // Die MTL ist eine Extra-Datei und bleibt Gästen verborgen (nur `.gltf` lädt Dateien nach).
    expect(sharedFile(db, obj.link, "miniatur.mtl")).toBeUndefined();
  });
});

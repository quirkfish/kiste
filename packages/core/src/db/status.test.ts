import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { addHuman } from "../../test/humans.ts";
import { newId, STATUS_REASON_MAX_LENGTH, type UserKind, VERSION_STATUSES } from "../index.ts";
import {
  createAsset,
  createProject,
  createVersion,
  type Db,
  getAsset,
  getVersion,
  listStatusChanges,
  makeVersionCurrent,
  openDb,
  openRejections,
  type RejectionFilter,
  registerBlob,
  type StatusActor,
  schema,
  searchAssets,
  setAssetArchived,
  setProjectArchived,
  setVersionStatus,
  updateVersion,
} from "./index.ts";

let db: Db;
beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-status-")), "data"));
});

const ADMIN_TOKEN: StatusActor = { userId: null };
const files = [{ path: "a.png", sha256: "a".repeat(64), role: "main" as const }];

/** Menschen und Agenten mit großgeschriebenem Anzeigenamen („Anna“), wie die Erwartungen ihn lesen. */
const addUser = (handle: string, options: { kind?: UserKind; isAdmin?: boolean } = {}) =>
  addHuman(db, handle, { name: handle[0]?.toUpperCase() + handle.slice(1), ...options });

/** Anker mit zwei Versionen (Version 1 vom Agenten), Kabine mit zwei; dazu eine Benutzerin und ein Agent. */
function seed() {
  const p = createProject(db, { name: "Space Boys" });
  registerBlob(db, { sha256: "a".repeat(64), size: 1, mime: "image/png" });
  const anna = addUser("anna");
  const bot = addUser("comfy-bot", { kind: "agent" });
  const anker = createAsset(db, { project: p.id, name: "Anker" });
  const kabine = createAsset(db, { project: p.id, name: "Kabine" });
  createVersion(db, { assetId: anker.id, files, createdBy: bot.id });
  createVersion(db, { assetId: anker.id, files, createdBy: bot.id });
  createVersion(db, { assetId: kabine.id, files, createdBy: bot.id });
  createVersion(db, { assetId: kabine.id, files, createdBy: anna.id });
  return { project: p, anker, kabine, anna, bot };
}

/** Setzt `updated_at` weit zurück, damit eine Aktivität sicher sichtbar wird. */
function resetActivity(assetId: string) {
  db.$client.prepare("UPDATE assets SET updated_at = 1000 WHERE id = ?").run(assetId);
}
const activity = (assetId: string) => getAsset(db, assetId).updatedAt.getTime();
const statusOf = (assetId: string, number: number) => getVersion(db, assetId, number).status;

describe("Status setzen", () => {
  test("Wechsel mit Akteur, Begründung und Zeit im Verlauf; der Asset-Status folgt der aktuellen Version", () => {
    const { anker, anna } = seed();
    expect(getAsset(db, anker.id).status).toBe("draft");

    const version = setVersionStatus(db, anna.actor, anker.id, 2, {
      status: "rejected",
      reason: "  Zu dunkel  ",
    });
    expect(version).toMatchObject({ number: 2, status: "rejected" });
    expect(getAsset(db, anker.id).status).toBe("rejected");

    const [change, ...rest] = listStatusChanges(db, anker.id);
    expect(rest).toEqual([]);
    expect(change).toMatchObject({
      assetId: anker.id,
      versionId: version.id,
      version: 2,
      from: "draft",
      to: "rejected",
      reason: "Zu dunkel",
      actor: { id: anna.id, handle: "anna", name: "Anna", kind: "human" },
    });
    expect(change?.createdAt).toBeInstanceOf(Date);
    expect(change?.id).toBeTruthy();
  });

  test("Admin-Token ohne Akteur; Agenten erscheinen als Agent", () => {
    const { anker, bot } = seed();
    setVersionStatus(db, bot.actor, anker.id, 2, { status: "review" });
    setVersionStatus(db, ADMIN_TOKEN, anker.id, 2, { status: "approved" });
    expect(listStatusChanges(db, anker.id).map((c) => c.actor)).toEqual([
      { id: bot.id, handle: "comfy-bot", name: "Comfy-bot", kind: "agent" },
      null,
    ]);
  });

  test("Agenten setzen nur draft und review; Freigeben und Verwerfen bleibt Menschen", () => {
    const { anker, anna, bot } = seed();
    expect(setVersionStatus(db, bot.actor, anker.id, 2, { status: "review" }).status).toBe(
      "review",
    );
    expect(setVersionStatus(db, bot.actor, anker.id, 2, { status: "draft" }).status).toBe("draft");
    for (const status of ["approved", "rejected"] as const) {
      expect(() => setVersionStatus(db, bot.actor, anker.id, 2, { status })).toThrow(
        expect.objectContaining({ code: "forbidden", reason: "agent_status_forbidden" }),
      );
    }
    expect(statusOf(anker.id, 2)).toBe("draft");
    expect(listStatusChanges(db, anker.id)).toHaveLength(2);

    // Auch wenn sich nichts ändern würde: Ein Agent bestätigt keine Freigabe.
    setVersionStatus(db, anna.actor, anker.id, 2, { status: "approved" });
    expect(() => setVersionStatus(db, bot.actor, anker.id, 2, { status: "approved" })).toThrow(
      expect.objectContaining({ reason: "agent_status_forbidden" }),
    );
    // Menschen und das Admin-Token dürfen alles.
    setVersionStatus(db, ADMIN_TOKEN, anker.id, 2, { status: "rejected" });
    expect(statusOf(anker.id, 2)).toBe("rejected");
  });

  test("Agenten nehmen kein Urteil eines Menschen zurück: an approved und rejected 403 (ADR 0025, Nachtrag)", () => {
    const { anker, anna, bot } = seed();
    for (const judged of ["approved", "rejected"] as const) {
      setVersionStatus(db, anna.actor, anker.id, 2, { status: judged });
      const changes = listStatusChanges(db, anker.id).length;
      for (const status of ["draft", "review"] as const) {
        expect(() => setVersionStatus(db, bot.actor, anker.id, 2, { status })).toThrow(
          expect.objectContaining({
            code: "forbidden",
            reason: "agent_status_forbidden",
            message: expect.stringContaining("neue Version"),
          }),
        );
      }
      expect(statusOf(anker.id, 2)).toBe(judged);
      expect(listStatusChanges(db, anker.id)).toHaveLength(changes);
    }
    // Andere Versionen bleiben offen; ein Mensch darf das Urteil zurücknehmen.
    expect(setVersionStatus(db, bot.actor, anker.id, 1, { status: "review" }).status).toBe(
      "review",
    );
    expect(setVersionStatus(db, anna.actor, anker.id, 2, { status: "review" }).status).toBe(
      "review",
    );
    expect(setVersionStatus(db, bot.actor, anker.id, 2, { status: "draft" }).status).toBe("draft");
  });

  test("jeder Wechsel zu einem anderen Status ist erlaubt, auch zurück; ohne Begründung `null`", () => {
    const { anker } = seed();
    let pairs = 0;
    // Alle geordneten Paare verschiedener Status, jeweils von der Ausgangslage aus hergestellt.
    for (const from of VERSION_STATUSES) {
      for (const to of VERSION_STATUSES) {
        if (from === to) continue;
        setVersionStatus(db, ADMIN_TOKEN, anker.id, 1, { status: from });
        setVersionStatus(db, ADMIN_TOKEN, anker.id, 1, { status: to, reason: "  " });
        expect(statusOf(anker.id, 1)).toBe(to);
        pairs++;
      }
    }
    expect(pairs).toBe(12);
    const changes = listStatusChanges(db, anker.id);
    expect(changes.at(-1)).toMatchObject({ reason: null });
    // Jeder Eintrag verbindet zwei verschiedene Status, und von = Stand davor.
    for (const [i, change] of changes.entries()) {
      expect(change.from).not.toBe(change.to);
      expect(change.from).toBe(changes[i - 1]?.to ?? "draft");
    }
  });

  test("gleicher Status: keine Änderung, kein Eintrag, keine Aktivität, auch mit anderer Begründung", () => {
    const { anker } = seed();
    setVersionStatus(db, ADMIN_TOKEN, anker.id, 2, { status: "approved", reason: "gut" });
    resetActivity(anker.id);

    const again = setVersionStatus(db, ADMIN_TOKEN, anker.id, 2, {
      status: "approved",
      reason: "doch anders",
    });
    expect(again).toEqual(getVersion(db, anker.id, 2));
    expect(listStatusChanges(db, anker.id)).toHaveLength(1);
    expect(listStatusChanges(db, anker.id)[0]?.reason).toBe("gut");
    expect(activity(anker.id)).toBe(1000);

    // Auch der Anfangsstatus `draft` ist ein Status: Draft → Draft ändert nichts.
    setVersionStatus(db, ADMIN_TOKEN, anker.id, 1, { status: "draft" });
    expect(listStatusChanges(db, anker.id)).toHaveLength(1);
  });

  test("Begründung: höchstens 2.000 Zeichen, sonst `invalid` ohne jede Änderung", () => {
    const { anker } = seed();
    const ok = "ä".repeat(STATUS_REASON_MAX_LENGTH);
    setVersionStatus(db, ADMIN_TOKEN, anker.id, 2, { status: "rejected", reason: ok });
    expect(listStatusChanges(db, anker.id)[0]?.reason).toBe(ok);

    resetActivity(anker.id);
    expect(() =>
      setVersionStatus(db, ADMIN_TOKEN, anker.id, 2, {
        status: "approved",
        reason: "x".repeat(STATUS_REASON_MAX_LENGTH + 1),
      }),
    ).toThrow(expect.objectContaining({ code: "invalid" }));
    expect(statusOf(anker.id, 2)).toBe("rejected");
    expect(listStatusChanges(db, anker.id)).toHaveLength(1);
    expect(activity(anker.id)).toBe(1000);
  });

  test("unbekanntes Asset oder unbekannte Version: `not_found`, nichts geschrieben", () => {
    const { anker } = seed();
    expect(() => setVersionStatus(db, ADMIN_TOKEN, anker.id, 9, { status: "approved" })).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    expect(() =>
      setVersionStatus(db, ADMIN_TOKEN, "gibts-nicht", 1, { status: "approved" }),
    ).toThrow(expect.objectContaining({ code: "not_found" }));
    expect(db.select().from(schema.statusChanges).all()).toEqual([]);
  });

  test("jeder Wechsel zählt als Aktivität, auch bei einer Version, die nicht die aktuelle ist", () => {
    const { anker, kabine } = seed();
    resetActivity(anker.id);
    resetActivity(kabine.id);

    setVersionStatus(db, ADMIN_TOKEN, anker.id, 1, { status: "review" }); // Version 1 ist nicht aktuell
    expect(activity(anker.id)).toBeGreaterThan(1000);
    expect(getAsset(db, anker.id).status).toBe("draft"); // der Asset-Status folgt der aktuellen Version 2
    expect(activity(kabine.id)).toBe(1000);
  });

  test("die Suche nach Status findet das Asset nach dem Wechsel", () => {
    const { anker } = seed();
    const names = (status: "draft" | "approved") =>
      searchAssets(db, { status }).items.map((a) => a.name);
    expect(names("approved")).toEqual([]);
    setVersionStatus(db, ADMIN_TOKEN, anker.id, 2, { status: "approved" });
    expect(names("approved")).toEqual(["Anker"]);
    expect(names("draft")).toEqual(["Kabine"]);
  });

  test("updateVersion ändert den Status nicht mehr: ein Weg, mit Verlauf", () => {
    const { anker } = seed();
    // @ts-expect-error `status` gehört nicht mehr zu den änderbaren Feldern.
    const updated = updateVersion(db, anker.id, 2, { status: "approved", note: "neu" });
    expect(updated).toMatchObject({ status: "draft", note: "neu" });
    expect(listStatusChanges(db, anker.id)).toEqual([]);
  });
});

describe("Verlauf", () => {
  test("älteste zuerst, je Asset oder je Version; unbekannte Version ist `not_found`", () => {
    const { anker, kabine, anna } = seed();
    setVersionStatus(db, anna.actor, anker.id, 2, { status: "review" });
    setVersionStatus(db, ADMIN_TOKEN, anker.id, 1, { status: "rejected", reason: "alt" });
    setVersionStatus(db, ADMIN_TOKEN, anker.id, 2, { status: "approved" });
    setVersionStatus(db, ADMIN_TOKEN, kabine.id, 2, { status: "approved" });

    const all = listStatusChanges(db, anker.id);
    expect(all.map((c) => [c.version, c.from, c.to])).toEqual([
      [2, "draft", "review"],
      [1, "draft", "rejected"],
      [2, "review", "approved"],
    ]);
    expect(listStatusChanges(db, anker.id, { version: 2 }).map((c) => c.to)).toEqual([
      "review",
      "approved",
    ]);
    expect(listStatusChanges(db, anker.id, { version: 1 }).map((c) => c.reason)).toEqual(["alt"]);
    expect(listStatusChanges(db, kabine.id)).toHaveLength(1);

    expect(() => listStatusChanges(db, anker.id, { version: 9 })).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    expect(() => listStatusChanges(db, "gibts-nicht")).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
  });

  test("Wechsel in derselben Millisekunde behalten ihre Reihenfolge", () => {
    const { anker } = seed();
    const order = ["review", "rejected", "approved", "draft", "review"] as const;
    for (const status of order) setVersionStatus(db, ADMIN_TOKEN, anker.id, 2, { status });
    db.$client.prepare("UPDATE status_changes SET created_at = 5000").run();
    expect(listStatusChanges(db, anker.id).map((c) => c.to)).toEqual([...order]);
  });
});

describe("offene Verwerfungen", () => {
  const rejectCurrent = (assetId: string, actor: StatusActor, reason?: string) =>
    setVersionStatus(db, actor, assetId, getAsset(db, assetId).currentVersion ?? 0, {
      status: "rejected",
      reason,
    });
  const open = (filter?: RejectionFilter) =>
    openRejections(db, filter).map((r) => `${r.asset.ref}#${r.version}`);

  test("verworfene aktuelle Version ist offen, mit Begründung, Urheber, Zeit und Ersteller", () => {
    const { anker, anna, bot } = seed();
    expect(open()).toEqual([]);
    rejectCurrent(anker.id, anna.actor, "Zu dunkel");

    const [rejection, ...rest] = openRejections(db);
    expect(rest).toEqual([]);
    expect(rejection).toMatchObject({
      asset: { id: anker.id, ref: "space-boys/anker", name: "Anker" },
      version: 2,
      creator: { id: bot.id, handle: "comfy-bot", kind: "agent" },
      reason: "Zu dunkel",
      rejectedBy: { id: anna.id, handle: "anna" },
    });
    expect(rejection?.rejectedAt).toBeInstanceOf(Date);
    expect(rejection?.versionId).toBe(getVersion(db, anker.id, 2).id);
  });

  test("eine neue Version erledigt die Verwerfung (sie wird automatisch aktuell)", () => {
    const { anker, anna } = seed();
    rejectCurrent(anker.id, anna.actor, "Zu dunkel");
    expect(open()).toEqual(["space-boys/anker#2"]);

    const created = createVersion(db, { assetId: anker.id, files });
    expect(created).toMatchObject({ number: 3, status: "draft" });
    expect(open()).toEqual([]);
    // Die verworfene Version 2 steht weiter als `rejected` im Verlauf, sie ist nur nicht mehr aktuell.
    expect(statusOf(anker.id, 2)).toBe("rejected");
  });

  test("„als aktuell markieren“ einer anderen Version erledigt sie; mit der verworfenen wieder offen", () => {
    const { anker, anna } = seed();
    rejectCurrent(anker.id, anna.actor);
    expect(open()).toEqual(["space-boys/anker#2"]);

    makeVersionCurrent(db, anker.id, 1);
    expect(open()).toEqual([]);

    // Version 1 ist jetzt aktuell: Wird sie verworfen, ist genau diese Verwerfung offen, die von Version 2 nicht.
    rejectCurrent(anker.id, anna.actor, "Auch nichts");
    expect(openRejections(db).map((r) => [r.version, r.reason])).toEqual([[1, "Auch nichts"]]);

    makeVersionCurrent(db, anker.id, 2);
    expect(openRejections(db).map((r) => [r.version, r.reason])).toEqual([[2, null]]);
  });

  test("ein anderer Status beendet die Verwerfung; die letzte Verwerfung liefert Begründung und Urheber", () => {
    const { anker, anna } = seed();
    rejectCurrent(anker.id, ADMIN_TOKEN, "Erste Runde");
    setVersionStatus(db, ADMIN_TOKEN, anker.id, 2, { status: "review" });
    expect(open()).toEqual([]);

    rejectCurrent(anker.id, anna.actor, "Zweite Runde");
    const [rejection] = openRejections(db);
    expect(rejection).toMatchObject({ reason: "Zweite Runde", rejectedBy: { handle: "anna" } });

    setVersionStatus(db, ADMIN_TOKEN, anker.id, 2, { status: "approved" });
    expect(open()).toEqual([]);
  });

  test("Filter nach Ersteller der Version; Admin-Token als Urheber ohne Benutzer", () => {
    const { anker, kabine, anna, bot } = seed();
    rejectCurrent(anker.id, ADMIN_TOKEN, "Zu dunkel"); // Ersteller: bot
    rejectCurrent(kabine.id, anna.actor, "Zu eckig"); // Version 2 der Kabine hat anna angelegt

    expect(open()).toHaveLength(2);
    expect(open({ createdBy: bot.id })).toEqual(["space-boys/anker#2"]);
    expect(open({ createdBy: anna.id })).toEqual(["space-boys/kabine#2"]);
    expect(open({ createdBy: newId() })).toEqual([]);
    expect(openRejections(db, { createdBy: bot.id })[0]?.rejectedBy).toBeNull();
  });

  test("älteste Verwerfung zuerst; ohne Verlauf verworfene vorneweg", () => {
    const { anker, kabine } = seed();
    rejectCurrent(anker.id, ADMIN_TOKEN);
    rejectCurrent(kabine.id, ADMIN_TOKEN);
    const rejectedAt = (assetId: string, at: number) =>
      db.$client
        .prepare("UPDATE status_changes SET created_at = ? WHERE asset_id = ?")
        .run(at, assetId);
    rejectedAt(kabine.id, 1000);
    rejectedAt(anker.id, 2000);
    expect(open()).toEqual(["space-boys/kabine#2", "space-boys/anker#2"]);
    rejectedAt(kabine.id, 3000);
    expect(open()).toEqual(["space-boys/anker#2", "space-boys/kabine#2"]);
    db.$client.prepare("DELETE FROM status_changes WHERE asset_id = ?").run(kabine.id);
    expect(open()).toEqual(["space-boys/kabine#2", "space-boys/anker#2"]);
  });

  test("nur aktive Assets in aktiven Projekten; Filter nach Projekten", () => {
    const { anker, kabine, project } = seed();
    const other = createProject(db, { name: "Anderes" });
    const boje = createAsset(db, { project: other.id, name: "Boje" });
    createVersion(db, { assetId: boje.id, files });
    for (const asset of [anker, kabine, boje]) rejectCurrent(asset.id, ADMIN_TOKEN);
    expect(open()).toEqual(["space-boys/anker#2", "space-boys/kabine#2", "anderes/boje#1"]);
    expect(open({ projectIds: [other.id] })).toEqual(["anderes/boje#1"]);
    expect(open({ projectIds: [] })).toEqual([]);

    setAssetArchived(db, kabine.id, true);
    expect(open()).toEqual(["space-boys/anker#2", "anderes/boje#1"]);
    setProjectArchived(db, project.id, true);
    expect(open()).toEqual(["anderes/boje#1"]);
    setProjectArchived(db, project.id, false);
    setAssetArchived(db, kabine.id, false);
    expect(open()).toHaveLength(3);
  });

  test("verworfen vor dem Verlauf (Altbestand): offen, aber ohne Begründung, Urheber und Zeit", () => {
    const { anker } = seed();
    db.$client
      .prepare("UPDATE versions SET status = 'rejected' WHERE asset_id = ? AND number = 2")
      .run(anker.id);
    expect(openRejections(db)).toMatchObject([
      { version: 2, reason: null, rejectedBy: null, rejectedAt: null },
    ]);
  });

  test("Assets ohne Version und ohne Verwerfung tauchen nicht auf", () => {
    const { project } = seed();
    createAsset(db, { project: project.id, name: "Leer" });
    expect(open()).toEqual([]);
  });
});

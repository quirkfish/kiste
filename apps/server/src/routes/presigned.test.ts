// Vorsignierte Upload- und Download-URLs (F-61, ADR 0009).
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { Writable } from "node:stream";
import { removeMember } from "@kiste/core/db";
import { pino } from "pino";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createPresigner, presignSecret } from "../presign.ts";
import { TEST_PUBLIC_URL, TEST_TOKEN, testApp } from "../testing.ts";

const png = readFileSync(
  new URL("../../../../packages/core/test/fixtures/comfyui.png", import.meta.url),
);
const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
const MINUTE = 60 * 1000;

/** Pfad und Query einer absoluten URL, für `app.request`. */
const local = (url: string) => {
  const { pathname, search } = new URL(url);
  return pathname + search;
};
const sigOf = (url: string) => new URL(url).searchParams.get("sig") ?? "";
/** Dieselbe URL mit anderer Signatur. */
const withSig = (url: string, sig: string) => {
  const u = new URL(url);
  u.searchParams.set("sig", sig);
  return u.href;
};

/** Apps dieser Datei; ihre Datenverzeichnisse (mit Dateien bis 3 MB) bleiben nicht liegen. */
const apps: ReturnType<typeof testApp>[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const t of apps.splice(0)) {
    t.db.$client.close();
    rmSync(dirname(t.dataDir), { recursive: true, force: true });
  }
});

async function setup(options: Parameters<typeof testApp>[0] = {}) {
  const t = testApp(options);
  apps.push(t);
  const project = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
  const asset = (await t.api("POST", "/assets", { project: project.id, name: "Anker" })).body;
  /** PUT wie `curl -T`: ohne Anmeldung, ohne Content-Type. */
  const put = async (
    url: string,
    body: RequestInit["body"],
    headers: Record<string, string> = {},
  ) => t.app.request(local(url), { method: "PUT", body, headers });
  const get = async (url: string, headers: Record<string, string> = {}, method = "GET") =>
    t.app.request(local(url), { method, headers });
  const intent = async (body: Record<string, unknown>, client = t.api) => {
    const res = await client("POST", "/upload-intents", body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body as { id: string; url: string; method: string; expiresAt: string };
  };
  const versionIntent = (extra: Record<string, unknown> = {}, client = t.api) =>
    intent({ target: { kind: "version", assetId: asset.id }, path: "bild.png", ...extra }, client);
  /** PUT mit einem Body-Stream (z. B. `gated`). */
  const send = async (
    url: string,
    body: ReadableStream<Uint8Array>,
    headers: Record<string, string> = {},
  ) => t.app.request(local(url), { method: "PUT", body, headers, duplex: "half" } as RequestInit);
  const root = join(t.dataDir, "blobs");
  // Das Verzeichnis legt der BlobStore erst beim ersten I/O-Durchlauf an; ohne Upload fehlt es womöglich noch.
  /** SHA-256 aller Dateien im BlobStore, ohne die unfertigen in `.tmp`. */
  const stored = () =>
    existsSync(root)
      ? readdirSync(root, { recursive: true, withFileTypes: true })
          .filter((e) => e.isFile() && !e.parentPath.startsWith(join(root, ".tmp")))
          .map((e) => e.name)
          .sort()
      : [];
  /** Unfertige Dateien in `.tmp`. */
  const staging = () => (existsSync(join(root, ".tmp")) ? readdirSync(join(root, ".tmp")) : []);
  return { ...t, project, asset, put, get, intent, versionIntent, send, stored, staging };
}

/**
 * Ein Body, der erst liefert, wenn `release()` kommt. `pulled` erfüllt sich, sobald der Server zu lesen beginnt, also
 * alle Prüfungen vor dem Upload hinter sich hat; `started` sagt, ob er das je tat. `highWaterMark: 0`: `pull` kommt erst,
 * wenn der Server liest, nicht schon beim Anlegen.
 */
function gated(data: Uint8Array | string) {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  let release = () => {};
  const open = new Promise<void>((resolve) => {
    release = resolve;
  });
  let onPull = () => {};
  const pulled = new Promise<void>((resolve) => {
    onPull = resolve;
  });
  const state = { started: false };
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (state.started) return controller.close();
        state.started = true;
        onPull();
        await open;
        controller.enqueue(bytes);
      },
    },
    { highWaterMark: 0 },
  );
  return { body, release, pulled, state };
}

/** JSON einer Antwort; Tests lesen beliebige Felder. */
// biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten.
const json = async (res: Response): Promise<any> => res.json();

const errorCode = async (res: Response) =>
  [res.status, ((await res.json()) as { error: { code: string } }).error.code] as const;

describe("Upload-Absichten", () => {
  test("`curl -T`: PUT ohne Anmeldung legt die Version samt Jobs an; zweite Nutzung → 403", async () => {
    const { put, versionIntent, asset, api, drain } = await setup();
    const before = Date.now();
    const created = await versionIntent({
      mime: "image/png",
      note: "erster Wurf",
      provenance: { tool: "comfyui", seed: 42 },
    });
    expect(created.method).toBe("PUT");
    expect(created.url).toBe(
      `${TEST_PUBLIC_URL}/api/v1/upload-intents/${created.id}?sig=${sigOf(created.url)}`,
    );
    expect(sigOf(created.url)).toMatch(/^[\w-]{43}$/);
    const expiresAt = Date.parse(created.expiresAt);
    expect(expiresAt).toBeGreaterThanOrEqual(before + 60 * MINUTE);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 60 * MINUTE);

    const res = await put(created.url, png);
    expect(res.status).toBe(201);
    const version = await json(res);
    expect(version).toMatchObject({
      assetId: asset.id,
      number: 1,
      note: "erster Wurf",
      provenance: { tool: "comfyui", seed: 42 },
      creator: null,
      files: [{ path: "bild.png", sha256: sha256(png), role: "main", mime: "image/png" }],
    });
    expect((await api("GET", `/assets/${asset.id}`)).body).toMatchObject({
      type: "image",
      currentVersion: 1,
    });
    // Wie bei den REST-Routen kommen Metadaten und Thumbnails per Job.
    await drain();
    const renditions = (await api("GET", `/assets/${asset.id}/versions/1/renditions`)).body;
    expect(renditions.status).toBe("done");

    expect(await errorCode(await put(created.url, png))).toEqual([403, "url_used"]);
    expect((await api("GET", `/assets/${asset.id}/versions`)).body.items).toHaveLength(1);
  });

  test("Antwort verloren: ein zweiter PUT meldet `url_used` samt angelegter Version bzw. Kandidat", async () => {
    const { put, versionIntent, intent, asset, project, api, agent, token } = await setup();
    const created = await versionIntent({ mime: "image/png" });
    const version = await json(await put(created.url, png));
    const again = await put(created.url, png);
    expect(again.status).toBe(403);
    expect((await json(again)).error).toEqual({
      code: "url_used",
      message: "Die URL wurde schon benutzt",
      details: {
        kind: "version",
        versionId: version.id,
        assetId: asset.id,
        ref: `${project.slug}/${asset.slug}`,
        number: 1,
      },
    });
    // Der zweite PUT legt nichts an.
    expect((await api("GET", `/assets/${asset.id}/versions`)).body.items).toHaveLength(1);

    const set = (await api("POST", `/projects/${project.slug}/candidate-sets`, { name: "Lauf" }))
      .body;
    const asCandidate = await intent({
      target: { kind: "candidate", setId: set.id },
      path: "1.png",
    });
    const candidate = await json(await put(asCandidate.url, png));
    expect((await json(await put(asCandidate.url, png))).error.details).toEqual({
      kind: "candidate",
      versionId: candidate.id,
      assetId: set.id,
      ref: `${project.slug}/${set.slug}`,
      number: 1,
    });

    // Darf der Aussteller nicht mehr (Token widerrufen), bleibt es bei `url_used` ohne Angaben.
    const bot = agent("comfy-bot");
    const client = token(bot.id);
    const botIntent = await versionIntent({}, client.request);
    expect((await put(botIntent.url, png)).status).toBe(201);
    await api("POST", `/agents/${bot.id}/tokens/${client.id}/revoke`);
    expect(await json(await put(botIntent.url, png))).toEqual({
      error: { code: "url_used", message: "Die URL wurde schon benutzt" },
    });
  });

  test("Ziel neues Asset oder Kandidat; Renditions als schon hochgeladene Blobs", async () => {
    const { put, intent, project, api, upload } = await setup();
    const thumb = await upload("vorschau", "image/webp");
    const asNew = await intent({
      target: { kind: "asset", project: project.slug, name: "Rumpf", description: "Konzept" },
      path: "rumpf.png",
      mime: "image/png",
      renditions: [{ kind: "thumb-256", sha256: thumb }],
      metadata: { stil: "lowpoly" },
    });
    const version = await json(await put(asNew.url, png));
    const asset = (await api("GET", "/assets/by-ref?ref=space-boys/rumpf")).body;
    expect(asset).toMatchObject({ id: version.assetId, name: "Rumpf", description: "Konzept" });
    expect(version.metadata).toEqual({ stil: "lowpoly" });
    const renditions = (await api("GET", `/assets/${asset.id}/versions/1/renditions`)).body.items;
    expect(renditions).toMatchObject([{ kind: "thumb-256", sha256: thumb, source: "uploaded" }]);

    const set = (await api("POST", `/projects/${project.slug}/candidate-sets`, { name: "Lauf" }))
      .body;
    const asCandidate = await intent({
      target: { kind: "candidate", setId: set.id },
      path: "1.png",
      provenance: { seed: 7 },
    });
    // Ohne `mime` zählt der Content-Type des Uploads.
    const res = await put(asCandidate.url, png, { "Content-Type": "image/png" });
    expect(res.status).toBe(201);
    const candidate = await json(res);
    expect(candidate).toMatchObject({
      assetId: set.id,
      number: 1,
      promoted: null,
      provenance: { seed: 7 },
      files: [{ path: "1.png", mime: "image/png" }],
    });
    expect((await api("GET", `/candidate-sets/${set.id}`)).body.counts.total).toBe(1);
  });

  test("der MIME-Typ aus `mime` oder dem Content-Type wird normalisiert gespeichert", async () => {
    const { put, versionIntent } = await setup();
    const named = await json(
      await put((await versionIntent({ mime: "Image/PNG; charset=binary" })).url, png),
    );
    expect(named.files[0].mime).toBe("image/png");
    const header = await json(
      await put((await versionIntent({ path: "b.png" })).url, png, {
        "Content-Type": "IMAGE/PNG;charset=binary",
      }),
    );
    expect(header.files[0].mime).toBe("image/png");
  });

  test("ohne mime und Content-Type wird die Datei application/octet-stream", async () => {
    const { put, versionIntent } = await setup();
    // Bytes statt Text: Einen String versähe `Request` selbst mit `text/plain`.
    const bytes = new TextEncoder().encode("rohe Bytes");
    const res = await put((await versionIntent({ path: "daten.bin" })).url, bytes);
    expect((await json(res)).files[0].mime).toBe("application/octet-stream");
  });

  test("Ziel unbekannt oder in fremdem Projekt → 404 wie bei den REST-Routen; ohne write 403", async () => {
    const { api, asset, project, agent, token } = await setup();
    const other = (await api("POST", "/projects", { name: "Andere" })).body;
    const foreign = (await api("POST", "/assets", { project: other.id, name: "Fremd" })).body;
    const set = (await api("POST", `/projects/${other.slug}/candidate-sets`, { name: "Lauf" }))
      .body;
    const bot = agent("comfy-bot");
    const restricted = token(bot.id, { projects: [project.id] });
    const create = (target: Record<string, unknown>, client = restricted.request) =>
      client("POST", "/upload-intents", { target, path: "a.png" });

    for (const [target, message] of [
      [{ kind: "version", assetId: foreign.id }, "Asset nicht gefunden"],
      [{ kind: "version", assetId: "gibts-nicht" }, "Asset nicht gefunden"],
      [{ kind: "asset", project: other.slug, name: "X" }, "Projekt nicht gefunden"],
      [{ kind: "candidate", setId: set.id }, "Kandidaten-Set nicht gefunden"],
      // Ein normales Asset ist kein Set.
      [{ kind: "candidate", setId: asset.id }, "Kandidaten-Set nicht gefunden"],
    ] as const) {
      const res = await create(target);
      expect([res.status, res.body.error.message], JSON.stringify(target)).toEqual([404, message]);
    }
    expect((await create({ kind: "version", assetId: asset.id })).status).toBe(201);

    const reader = token(bot.id, { scopes: ["read"] });
    const denied = await create({ kind: "version", assetId: asset.id }, reader.request);
    expect([denied.status, denied.body.error.code]).toEqual([403, "insufficient_scope"]);
  });

  test("ungültiger Pfad oder unbekannte Rendition fallen schon beim Anlegen auf", async () => {
    const { api, asset } = await setup();
    const target = { kind: "version", assetId: asset.id };
    for (const body of [
      { target, path: "../bild.png" },
      { target, path: "a.png", renditions: [{ kind: "thumb-256", sha256: "f".repeat(64) }] },
    ]) {
      expect((await api("POST", "/upload-intents", body)).status).toBe(422);
    }
    expect(
      (await api("POST", "/upload-intents", { target, path: "a.png", mime: "kein mime" })).status,
    ).toBe(400);
    // Strikt (UploadIntentCreate erbt von VersionCreate): ein unbekanntes Feld ist ein Fehler, keine Absicht entsteht.
    const unknown = await api("POST", "/upload-intents", { target, path: "a.png", seed: 42 });
    expect([unknown.status, unknown.body.error.code]).toEqual([400, "validation_failed"]);
  });

  test("abgelaufene oder manipulierte URL → 403; ohne Signatur 400", async () => {
    const { put, versionIntent, asset, api } = await setup();
    const first = await versionIntent();
    const second = await versionIntent();
    const sig = sigOf(first.url);
    const flipped = `${sig.slice(0, 10)}${sig[10] === "A" ? "B" : "A"}${sig.slice(11)}`;
    for (const url of [
      withSig(first.url, flipped),
      withSig(first.url, `${sig}A`),
      withSig(first.url, sig.slice(0, -1)),
      withSig(first.url, ""),
      // Signatur einer anderen Absicht
      withSig(first.url, sigOf(second.url)),
      `${TEST_PUBLIC_URL}/api/v1/upload-intents/${newIdLike(first.id)}?sig=${sig}`,
    ]) {
      expect(await errorCode(await put(url, png)), url).toEqual([403, "invalid_signature"]);
    }
    const missing = await put(first.url.split("?")[0] ?? "", png);
    expect(missing.status).toBe(400);
    expect(JSON.stringify(await missing.json())).not.toContain(sig);

    // Nach einer Stunde abgelaufen; die unveränderte URL galt bis dahin.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse(first.expiresAt));
    expect(await errorCode(await put(first.url, png))).toEqual([403, "url_expired"]);
    vi.setSystemTime(Date.parse(first.expiresAt) - 1);
    expect((await put(first.url, png)).status).toBe(201);
    expect((await api("GET", `/assets/${asset.id}/versions`)).body.items).toHaveLength(1);
  });

  test("widerrufener Token des Ausstellers → 403, ebenso abgelaufener Token, deaktivierter Agent, fremdes Projekt", async () => {
    const { put, versionIntent, asset, project, api, agent, token } = await setup();
    const bot = agent("comfy-bot");
    const issue = (client: { request: typeof api }) => versionIntent({}, client.request);
    const notAuthorized = [403, "issuer_not_authorized"];

    const revoked = token(bot.id);
    const fromRevoked = await issue(revoked);
    await api("POST", `/agents/${bot.id}/tokens/${revoked.id}/revoke`);
    expect(await errorCode(await put(fromRevoked.url, png))).toEqual(notAuthorized);

    const expiring = token(bot.id, { expiresAt: new Date(Date.now() + 30 * MINUTE) });
    const fromExpiring = await issue(expiring);

    const fromDisabled = await issue(token(bot.id));
    await api("POST", `/agents/${bot.id}/disable`);
    expect(await errorCode(await put(fromDisabled.url, png))).toEqual(notAuthorized);
    // Ein gescheiterter Versuch verbraucht die URL nicht: wieder aktiviert, gilt sie.
    await api("POST", `/agents/${bot.id}/enable`);
    const ok = await put(fromDisabled.url, png);
    expect(ok.status).toBe(201);
    expect((await json(ok)).creator).toMatchObject({ handle: "comfy-bot", kind: "agent" });

    // Das Asset zieht in ein Projekt um, auf das das beschränkte Token keinen Zugriff hat.
    const restricted = token(bot.id, { projects: [project.id] });
    const fromRestricted = await issue(restricted);
    const other = (await api("POST", "/projects", { name: "Andere" })).body;
    await api("POST", `/assets/${asset.id}/move`, { project: other.id });
    expect(await errorCode(await put(fromRestricted.url, png))).toEqual(notAuthorized);
    await api("POST", `/assets/${asset.id}/move`, { project: project.id });
    expect((await put(fromRestricted.url, png)).status).toBe(201);

    // Das Token läuft nach 30 Minuten ab, die URL erst nach einer Stunde.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 31 * MINUTE);
    expect(await errorCode(await put(fromExpiring.url, png))).toEqual(notAuthorized);
  });

  test("passen Art, Benutzer und Token des Ausstellers nicht zusammen → 403, nie Admin-Rechte", async () => {
    const { put, versionIntent, agent, token, db, stored } = await setup();
    const bot = agent("comfy-bot");
    const other = agent("anderer-bot");
    const client = token(bot.id);
    const foreign = token(other.id);
    const update = db.$client.prepare(
      "update upload_intents set issuer_kind = ?, issued_by = ?, token_id = ? where id = ?",
    );
    for (const [kind, userId, tokenId] of [
      // z. B. ein späteres ON DELETE SET NULL: aus einem Token-Aussteller darf kein Admin werden.
      ["token", null, null],
      ["token", bot.id, null],
      ["session", null, null],
      ["admin", bot.id, null],
      ["admin", null, client.id],
      // Token eines anderen Benutzers
      ["token", bot.id, foreign.id],
      ["unbekannt", null, null],
    ] as const) {
      const created = await versionIntent({}, client.request);
      update.run(kind, userId, tokenId, created.id);
      const label = `${kind} ${userId} ${tokenId}`;
      expect(await errorCode(await put(created.url, png)), label).toEqual([
        403,
        "issuer_not_authorized",
      ]);
    }
    expect(stored()).toEqual([]);
  });

  test("lässt sich das Projekt des Ziels nicht ermitteln → 403, mit einer Meldung über das Ziel, nicht das Token", async () => {
    const { put, versionIntent, db, api, agent, token, project, asset } = await setup();
    const created = await versionIntent();
    db.$client
      .prepare("update upload_intents set target = ? where id = ?")
      .run(JSON.stringify({ kind: "version", assetId: "gibts-nicht" }), created.id);
    const gone = await json(await put(created.url, png));
    expect(gone.error).toEqual({
      code: "issuer_not_authorized",
      message:
        "Das Ziel der URL gibt es nicht mehr, oder wer sie ausgestellt hat, hat keinen Zugriff mehr auf sein Projekt",
    });

    // Ein Ziel in einem Projekt, das das Token nicht mehr sehen darf, sieht genauso aus (ADR 0008).
    const bot = agent("comfy-bot");
    const restricted = token(bot.id, { projects: [project.id] });
    const fromRestricted = await versionIntent({}, restricted.request);
    const other = (await api("POST", "/projects", { name: "Andere" })).body;
    await api("POST", `/assets/${asset.id}/move`, { project: other.id });
    expect((await json(await put(fromRestricted.url, png))).error).toEqual(gone.error);

    // Gilt das Token selbst nicht mehr, sagt die Meldung das.
    const revoked = token(bot.id);
    const fromRevoked = await versionIntent({}, revoked.request);
    await api("POST", `/agents/${bot.id}/tokens/${revoked.id}/revoke`);
    expect((await json(await put(fromRevoked.url, png))).error).toEqual({
      code: "issuer_not_authorized",
      message:
        "Wer die URL ausgestellt hat, darf das nicht mehr (Token widerrufen oder abgelaufen, Benutzer deaktiviert)",
    });
  });

  test("Session als Aussteller: zählt der Benutzer, nicht die Session", async () => {
    const { put, asset, user } = await setup();
    const rainer = user("rainer", { projects: { "space-boys": "editor" } });
    const created = await rainer.request("POST", "/upload-intents", {
      target: { kind: "version", assetId: asset.id },
      path: "bild.png",
    });
    expect(created.status).toBe(201);
    await rainer.request("POST", "/auth/logout");
    const res = await put(created.body.url, png);
    expect(res.status).toBe(201);
    expect((await json(res)).creator).toMatchObject({ handle: "rainer" });
  });

  test("über KISTE_MAX_UPLOAD_BYTES → 413 ohne Teildatei; die URL bleibt nutzbar", async () => {
    const { app, put, versionIntent, db, stored, staging } = await setup({ maxUploadBytes: 1024 });
    const created = await versionIntent();

    // Ohne Content-Length: der Server zählt mit und bricht nach dem Limit ab.
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(new Uint8Array(512).fill(pulled));
      },
    });
    const streamed = await app.request(local(created.url), {
      method: "PUT",
      body: endless,
      duplex: "half",
    } as RequestInit);
    expect(await errorCode(streamed)).toEqual([413, "too_large"]);
    expect(pulled).toBeLessThan(10);
    expect(staging()).toEqual([]);
    expect(stored()).toEqual([]);
    expect(db.$client.prepare("select count(*) as n from blobs").get()).toEqual({ n: 0 });

    // Mit zu großer Content-Length: 413, bevor etwas gelesen wird.
    const declared = await put(created.url, "x", { "Content-Length": "2048" });
    expect(await errorCode(declared)).toEqual([413, "too_large"]);

    expect((await put(created.url, new Uint8Array(1024))).status).toBe(201);
  });

  test("X-Content-SHA256: abweichend → 422 ohne Datei im Speicher, die URL bleibt nutzbar; passend → 201", async () => {
    const { put, versionIntent, stored, staging } = await setup();
    const created = await versionIntent();
    const wrong = await put(created.url, png, { "X-Content-SHA256": sha256("anders") });
    expect(await errorCode(wrong)).toEqual([422, "sha256_mismatch"]);
    expect(stored()).toEqual([]);
    expect(staging()).toEqual([]);
    const ok = await put(created.url, png, { "X-Content-SHA256": sha256(png).toUpperCase() });
    expect(ok.status).toBe(201);
    expect(stored()).toEqual([sha256(png)]);
  });

  test("eine benutzte URL liest und schreibt nichts", async () => {
    const { put, send, versionIntent, stored, staging } = await setup();
    const created = await versionIntent();
    expect((await put(created.url, png)).status).toBe(201);
    const replay = gated("noch eine Datei");
    expect(await errorCode(await send(created.url, replay.body))).toEqual([403, "url_used"]);
    expect(replay.state.started).toBe(false);
    expect(stored()).toEqual([sha256(png)]);
    expect(staging()).toEqual([]);
  });

  test("Token des Ausstellers während des Uploads widerrufen → 403, keine Datei im Speicher", async () => {
    const { api, send, versionIntent, agent, token, stored, staging, db } = await setup();
    const bot = agent("comfy-bot");
    const client = token(bot.id);
    const created = await versionIntent({}, client.request);
    const upload = gated("Inhalt");
    const response = send(created.url, upload.body);
    await upload.pulled;
    await api("POST", `/agents/${bot.id}/tokens/${client.id}/revoke`);
    upload.release();
    expect(await errorCode(await response)).toEqual([403, "issuer_not_authorized"]);
    expect(stored()).toEqual([]);
    expect(staging()).toEqual([]);
    const row = db.$client
      .prepare("select used_at from upload_intents where id = ?")
      .get(created.id);
    expect(row).toEqual({ used_at: null });
  });

  test("scheitert das Anlegen nach dem Upload (Slug inzwischen vergeben) → 409, keine Datei im Speicher", async () => {
    const { api, put, intent, project, stored, staging } = await setup();
    const created = await intent({
      target: { kind: "asset", project: project.id, name: "Rumpf", slug: "rumpf" },
      path: "rumpf.png",
    });
    await api("POST", "/assets", { project: project.id, name: "Rumpf", slug: "rumpf" });
    expect((await put(created.url, png)).status).toBe(409);
    expect(stored()).toEqual([]);
    expect(staging()).toEqual([]);
  });

  test("zwei gleichzeitige Uploads an dieselbe URL: der zweite → 409 ohne zu lesen, keine verwaiste Datei", async () => {
    const { send, versionIntent, asset, api, stored, staging } = await setup();
    const created = await versionIntent();
    const first = gated("eins");
    const firstResponse = send(created.url, first.body);
    // Der erste hat alle Prüfungen hinter sich und liest; jetzt kommt der zweite.
    await first.pulled;
    const second = gated("zwei");
    expect(await errorCode(await send(created.url, second.body))).toEqual([
      409,
      "upload_in_progress",
    ]);
    expect(second.state.started).toBe(false);
    first.release();
    expect((await firstResponse).status).toBe(201);
    expect(stored()).toEqual([sha256("eins")]);
    expect(staging()).toEqual([]);
    // Danach ist die URL benutzt.
    expect(await errorCode(await send(created.url, gated("drei").body))).toEqual([403, "url_used"]);
    expect((await api("GET", `/assets/${asset.id}/versions`)).body.items).toHaveLength(1);
  });

  test("scheitert der laufende Upload, ist die URL wieder frei", async () => {
    const { send, put, versionIntent, stored, staging } = await setup();
    const created = await versionIntent();
    const first = gated("eins");
    const firstResponse = send(created.url, first.body, { "X-Content-SHA256": sha256("anders") });
    await first.pulled;
    expect((await send(created.url, gated("zwei").body)).status).toBe(409);
    first.release();
    expect(await errorCode(await firstResponse)).toEqual([422, "sha256_mismatch"]);
    expect((await put(created.url, png)).status).toBe(201);
    expect(stored()).toEqual([sha256(png)]);
    expect(staging()).toEqual([]);
  });

  test("eine JSON-Datei über 2 MB ist kein JSON-Body", async () => {
    const { put, versionIntent } = await setup();
    const created = await versionIntent({ path: "daten.json" });
    const file = JSON.stringify({ werte: "x".repeat(3 * 1024 * 1024) });
    const res = await put(created.url, file, { "Content-Type": "application/json" });
    expect(res.status).toBe(201);
    expect((await json(res)).files[0]).toMatchObject({
      mime: "application/json",
      size: file.length,
    });
  });
});

describe("Ziel blob (#182)", () => {
  /** Zeilen in einer Tabelle, für „es entstand nichts“. */
  const count = (t: Awaited<ReturnType<typeof setup>>, table: string) =>
    (t.db.$client.prepare(`select count(*) as n from ${table}`).get() as { n: number }).n;
  const blobIntent = (
    t: Awaited<ReturnType<typeof setup>>,
    client = t.api,
    extra: Record<string, unknown> = {},
  ) => t.intent({ target: { kind: "blob" }, path: "vorschau.glb", ...extra }, client);

  test("PUT legt nur den Blob an: 201 mit sha256, size, mime; lesbar per GET /blobs; keine Version, kein Job, keine Audit-Zeile", async () => {
    const t = await setup();
    const tables = ["versions", "jobs", "audit_events", "assets"];
    const before = tables.map((table) => count(t, table));
    const created = await blobIntent(t, t.api, { mime: "model/gltf-binary" });
    expect(created.method).toBe("PUT");
    const res = await t.put(created.url, png);
    expect(res.status).toBe(201);
    expect(await json(res)).toEqual({
      sha256: sha256(png),
      size: png.length,
      mime: "model/gltf-binary",
    });
    const blob = await t.app.request(`/api/v1/blobs/${sha256(png)}`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(blob.status).toBe(200);
    expect(Buffer.from(await blob.arrayBuffer()).equals(png)).toBe(true);
    expect(tables.map((table) => count(t, table))).toEqual(before);
    expect(t.stored()).toEqual([sha256(png)]);
  });

  test("einmal gültig: zweiter PUT 403 url_used ohne details, abgelaufen url_expired; sha256_mismatch verbraucht nichts", async () => {
    const t = await setup();
    const created = await blobIntent(t);
    const wrong = await t.put(created.url, png, { "X-Content-SHA256": "0".repeat(64) });
    expect(await errorCode(wrong)).toEqual([422, "sha256_mismatch"]);
    expect(t.stored()).toEqual([]);
    expect((await t.put(created.url, png, { "X-Content-SHA256": sha256(png) })).status).toBe(201);
    expect(await json(await t.put(created.url, png))).toEqual({
      error: { code: "url_used", message: "Die URL wurde schon benutzt" },
    });

    const later = await blobIntent(t);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse(later.expiresAt));
    expect(await errorCode(await t.put(later.url, "spät"))).toEqual([403, "url_expired"]);
  });

  test("Notiz, Metadaten, Herkunft oder Renditions zusammen mit blob → 422 invalid, keine Absicht", async () => {
    const t = await setup();
    const thumb = await t.upload("vorschau", "image/webp");
    for (const extra of [
      { note: "x" },
      { metadata: { a: 1 } },
      { provenance: { seed: 1 } },
      { renditions: [{ kind: "thumb-256", sha256: thumb }] },
    ]) {
      const res = await t.api("POST", "/upload-intents", {
        target: { kind: "blob" },
        path: "a.glb",
        ...extra,
      });
      expect([res.status, res.body.error.code], JSON.stringify(extra)).toEqual([422, "invalid"]);
    }
    // Strikt: Ein Ziel blob mit weiteren Feldern ist kein gültiges Ziel.
    const extraField = await t.api("POST", "/upload-intents", {
      target: { kind: "blob", assetId: t.asset.id },
      path: "a.glb",
    });
    expect([extraField.status, extraField.body.error.code]).toEqual([400, "validation_failed"]);
    expect(count(t, "upload_intents")).toBe(0);
  });

  test("Rolle des Ausstellers: Bearbeiter irgendwo darf; Betrachter, ohne Mitgliedschaft, Token ohne Bearbeiter-Projekt → 403 insufficient_role", async () => {
    const t = await setup();
    const other = (await t.api("POST", "/projects", { name: "Andere" })).body;
    const anna = t.user("anna", { projects: { [other.id]: "editor" } });
    const vera = t.user("vera", { projects: { "space-boys": "viewer" } });
    const nobody = t.user("niemand");
    // Bearbeiterin in „Andere“, Betrachterin in Space Boys; ihr Token reicht nur nach Space Boys.
    const mixed = t.user("mia", { projects: { [other.id]: "editor", "space-boys": "viewer" } });
    const mixedToken = t.token(mixed.id, { projects: [t.project.id] });
    const bot = t.agent("comfy-bot");

    for (const client of [
      anna.request,
      t.token(anna.id).request,
      t.token(bot.id, { projects: [t.project.id] }).request,
      t.token(bot.id).request,
      t.api,
    ]) {
      const created = await blobIntent(t, client);
      expect((await t.put(created.url, `von ${created.id}`)).status).toBe(201);
    }

    for (const [label, client] of [
      ["Betrachter", vera.request],
      ["ohne Mitgliedschaft", nobody.request],
      ["Token ohne Bearbeiter-Projekt", mixedToken.request],
    ] as const) {
      const res = await client("POST", "/upload-intents", {
        target: { kind: "blob" },
        path: "a.glb",
      });
      expect([res.status, res.body.error.code], label).toEqual([403, "insufficient_role"]);
    }
    const reader = t.token(bot.id, { scopes: ["read"] });
    const denied = await reader.request("POST", "/upload-intents", {
      target: { kind: "blob" },
      path: "a.glb",
    });
    expect([denied.status, denied.body.error.code]).toEqual([403, "insufficient_scope"]);
    expect(count(t, "upload_intents")).toBe(5);
  });

  test("beim Einlösen zählt der Aussteller von dann: herabgestuft, Token widerrufen oder abgelaufen, Benutzer deaktiviert → 403 issuer_not_authorized", async () => {
    const t = await setup();
    const notAuthorized = [403, "issuer_not_authorized"];
    const anna = t.user("anna", { projects: { "space-boys": "editor" } });
    const annaToken = t.token(anna.id);
    const fromSession = await blobIntent(t, anna.request);
    const fromToken = await blobIntent(t, annaToken.request);
    t.join(anna, "space-boys", "viewer");
    for (const { url } of [fromSession, fromToken]) {
      const res = await t.put(url, png);
      expect(await errorCode(res.clone())).toEqual(notAuthorized);
      expect((await json(res)).error.message).toBe(
        "Wer die URL ausgestellt hat, hat in keinem erreichbaren Projekt mehr die nötige Rolle",
      );
    }
    expect(t.stored()).toEqual([]);
    // Wieder Bearbeiterin: Die gescheiterten Versuche haben die URLs nicht verbraucht.
    t.join(anna, "space-boys", "editor");
    expect((await t.put(fromSession.url, png)).status).toBe(201);

    const bot = t.agent("comfy-bot");
    const revoked = t.token(bot.id);
    const fromRevoked = await blobIntent(t, revoked.request);
    await t.api("POST", `/agents/${bot.id}/tokens/${revoked.id}/revoke`);
    expect(await errorCode(await t.put(fromRevoked.url, png))).toEqual(notAuthorized);

    const fromDisabled = await blobIntent(t, t.token(bot.id).request);
    await t.api("POST", `/agents/${bot.id}/disable`);
    expect(await errorCode(await t.put(fromDisabled.url, png))).toEqual(notAuthorized);
    await t.api("POST", `/agents/${bot.id}/enable`);

    const expiring = t.token(bot.id, { expiresAt: new Date(Date.now() + 30 * MINUTE) });
    const fromExpiring = await blobIntent(t, expiring.request);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 31 * MINUTE);
    expect(await errorCode(await t.put(fromExpiring.url, png))).toEqual(notAuthorized);
  });

  test("Wiederholung mit Idempotency-Key: dieselbe URL, solange der Aussteller irgendwo Bearbeiter ist", async () => {
    const t = await setup();
    const anna = t.user("anna", { projects: { "space-boys": "editor" } });
    const client = t.token(anna.id);
    const send = () =>
      t.app.request("/api/v1/upload-intents", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${client.token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "blob-1",
        },
        body: JSON.stringify({ target: { kind: "blob" }, path: "a.glb" }),
      });
    const first = await json(await send());
    expect((await json(await send())).url).toBe(first.url);
    t.join(anna, "space-boys", "viewer");
    expect(await errorCode(await send())).toEqual([403, "insufficient_role"]);
  });
});

describe("Download-URLs", () => {
  async function withVersion() {
    const t = await setup();
    const shaTxt = await t.upload("0123456789", "text/plain");
    const shaHtml = await t.upload("<script>alert(1)</script>", "text/html");
    const shaPng = await t.upload(png, "image/png");
    await t.api("POST", `/assets/${t.asset.id}/versions`, {
      files: [
        { path: "bild.png", sha256: shaPng, role: "main" },
        { path: "texte/zahlen.txt", sha256: shaTxt, role: "extra" },
        { path: "seite.html", sha256: shaHtml, role: "extra" },
      ],
    });
    const downloadUrl = async (body: Record<string, unknown>, client = t.api) => {
      const res = await client("POST", "/download-urls", {
        assetId: t.asset.id,
        version: 1,
        ...body,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body as { url: string; method: string; expiresAt: string };
    };
    return { ...t, downloadUrl };
  }

  test("Datei ohne Anmeldung, 15 Minuten, mehrfach, mit Range, ETag und sicheren Headern", async () => {
    const { get, downloadUrl } = await withVersion();
    const before = Date.now();
    const created = await downloadUrl({ path: "texte/zahlen.txt" });
    expect(created.method).toBe("GET");
    expect(created.url).toMatch(
      new RegExp(`^${TEST_PUBLIC_URL}/api/v1/downloads/[\\w-]+\\?sig=[\\w-]{43}$`),
    );
    const expiresAt = Date.parse(created.expiresAt);
    expect(expiresAt).toBeGreaterThanOrEqual(before + 15 * MINUTE);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 15 * MINUTE);

    const whole = await get(created.url);
    expect(whole.status).toBe(200);
    expect(await whole.text()).toBe("0123456789");
    expect(whole.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(whole.headers.get("content-disposition")).toContain('inline; filename="zahlen.txt"');
    expect(whole.headers.get("content-security-policy")).toContain("sandbox");
    expect(whole.headers.get("x-content-type-options")).toBe("nosniff");
    expect(whole.headers.get("etag")).toBe(`"${sha256("0123456789")}"`);

    const part = await get(created.url, { Range: "bytes=2-5" });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(await part.text()).toBe("2345");
    const head = await get(created.url, {}, "HEAD");
    expect([head.status, head.headers.get("content-length")]).toEqual([200, "10"]);
    expect((await get(created.url, { "If-None-Match": `"${sha256("0123456789")}"` })).status).toBe(
      304,
    );
  });

  test("HTML kommt als Anhang, nie als Dokument", async () => {
    const { get, downloadUrl } = await withVersion();
    const res = await get((await downloadUrl({ path: "seite.html" })).url);
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="seite.html"/);
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
  });

  test("Rendition einer Version", async () => {
    const { get, downloadUrl, drain } = await withVersion();
    await drain();
    const res = await get((await downloadUrl({ rendition: "thumb-256" })).url);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(new TextDecoder().decode(new Uint8Array(await res.arrayBuffer()).slice(8, 12))).toBe(
      "WEBP",
    );
  });

  test("Unbekanntes oder Fremdes → 404 beim Ausstellen; genau eins von path und rendition", async () => {
    const { api, asset, project, agent, token } = await withVersion();
    const other = (await api("POST", "/projects", { name: "Andere" })).body;
    const foreign = (await api("POST", "/assets", { project: other.id, name: "Fremd" })).body;
    const bot = agent("comfy-bot");
    const restricted = token(bot.id, { projects: [project.id], scopes: ["read"] });
    const create = (body: Record<string, unknown>) =>
      restricted.request("POST", "/download-urls", { assetId: asset.id, version: 1, ...body });

    for (const [body, message] of [
      [{ assetId: foreign.id, path: "bild.png" }, "Asset nicht gefunden"],
      [{ assetId: "gibts-nicht", path: "bild.png" }, "Asset nicht gefunden"],
      [{ version: 9, path: "bild.png" }, "Version 9 nicht gefunden"],
      [{ path: "fehlt.png" }, "Datei „fehlt.png“ nicht gefunden"],
      [{ rendition: "thumb-256" }, "Rendition „thumb-256“ nicht gefunden"],
    ] as const) {
      const res = await create(body);
      expect([res.status, res.body.error.message], JSON.stringify(body)).toEqual([404, message]);
    }
    expect((await create({})).status).toBe(400);
    expect((await create({ path: "bild.png", rendition: "thumb-256" })).status).toBe(400);
    expect((await create({ path: "bild.png" })).status).toBe(200);

    const writer = token(bot.id, { scopes: ["write"] });
    const denied = await writer.request("POST", "/download-urls", {
      assetId: asset.id,
      version: 1,
      path: "bild.png",
    });
    expect([denied.status, denied.body.error.code]).toEqual([403, "insufficient_scope"]);
  });

  test("abgelaufen, manipuliert, Upload-Signatur oder widerrufener Token → 403", async () => {
    const { get, downloadUrl, versionIntent, api, agent, token } = await withVersion();
    const created = await downloadUrl({ path: "bild.png" });
    const sig = sigOf(created.url);
    const id = new URL(created.url).pathname.split("/").at(-1) ?? "";
    // Ein anderes Ziel in der ID, die Signatur bleibt: passt nicht mehr.
    const grant = JSON.parse(Buffer.from(id, "base64url").toString());
    const forged = Buffer.from(JSON.stringify({ ...grant, p: "seite.html" })).toString("base64url");
    const upload = await versionIntent();
    for (const url of [
      withSig(created.url, `${sig.slice(0, -2)}xx`),
      `${TEST_PUBLIC_URL}/api/v1/downloads/${forged}?sig=${sig}`,
      // Die Signatur einer Upload-URL gilt nicht für einen Download mit derselben ID.
      `${TEST_PUBLIC_URL}/api/v1/downloads/${upload.id}?sig=${sigOf(upload.url)}`,
      `${TEST_PUBLIC_URL}/api/v1/downloads/kein-json?sig=${sig}`,
    ]) {
      expect(await errorCode(await get(url)), url).toEqual([403, "invalid_signature"]);
    }

    const bot = agent("comfy-bot");
    const client = token(bot.id, { scopes: ["read"] });
    const fromToken = await downloadUrl({ path: "bild.png" }, client.request);
    expect((await get(fromToken.url)).status).toBe(200);
    await api("POST", `/agents/${bot.id}/tokens/${client.id}/revoke`);
    expect(await errorCode(await get(fromToken.url))).toEqual([403, "issuer_not_authorized"]);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse(created.expiresAt) - 1);
    expect((await get(created.url)).status).toBe(200);
    vi.setSystemTime(Date.parse(created.expiresAt));
    expect(await errorCode(await get(created.url))).toEqual([403, "url_expired"]);
  });
});

describe("Download-URLs: Rechte des Ausstellers", () => {
  test("Asset zieht aus den Projekten des beschränkten Tokens → 403; zurück → 200", async () => {
    const { api, asset, project, agent, token, get, upload } = await setup();
    const sha = await upload("0123456789", "text/plain");
    await api("POST", `/assets/${asset.id}/versions`, {
      files: [{ path: "a.txt", sha256: sha, role: "main" }],
    });
    const bot = agent("comfy-bot");
    const restricted = token(bot.id, { projects: [project.id], scopes: ["read"] });
    const created = await restricted.request("POST", "/download-urls", {
      assetId: asset.id,
      version: 1,
      path: "a.txt",
    });
    expect(created.status).toBe(200);
    expect((await get(created.body.url)).status).toBe(200);
    const other = (await api("POST", "/projects", { name: "Andere" })).body;
    await api("POST", `/assets/${asset.id}/move`, { project: other.id });
    expect(await errorCode(await get(created.body.url))).toEqual([403, "issuer_not_authorized"]);
    await api("POST", `/assets/${asset.id}/move`, { project: project.id });
    expect((await get(created.body.url)).status).toBe(200);
  });

  test("passen Art, Benutzer und Token in den signierten Angaben nicht zusammen → 403", async () => {
    const { api, asset, agent, token, get, upload, db } = await setup();
    const sha = await upload("0123456789", "text/plain");
    await api("POST", `/assets/${asset.id}/versions`, {
      files: [{ path: "a.txt", sha256: sha, role: "main" }],
    });
    const bot = agent("comfy-bot");
    const client = token(bot.id, { scopes: ["read"] });
    const created = await client.request("POST", "/download-urls", {
      assetId: asset.id,
      version: 1,
      path: "a.txt",
    });
    const id = new URL(created.body.url).pathname.split("/").at(-1) ?? "";
    const grant = JSON.parse(Buffer.from(id, "base64url").toString());
    expect(grant).toMatchObject({ k: "token", u: bot.id, t: client.id });
    // Mit dem Geheimnis des Servers signiert, also echt: Es geht nur um die Prüfung der Angaben.
    const presigner = createPresigner(presignSecret(db));
    const signed = (changes: Record<string, unknown>) => {
      const forged = Buffer.from(JSON.stringify({ ...grant, ...changes })).toString("base64url");
      return `${TEST_PUBLIC_URL}/api/v1/downloads/${forged}?sig=${presigner.sign("download", forged)}`;
    };
    expect((await get(signed({}))).status).toBe(200);
    for (const changes of [
      { t: null },
      { k: "admin" },
      { k: "admin", u: null },
      { k: "session", u: null, t: null },
      { u: null, t: null },
      { k: "unbekannt" },
    ]) {
      expect(await errorCode(await get(signed(changes))), JSON.stringify(changes)).toEqual([
        403,
        "issuer_not_authorized",
      ]);
    }
  });
});

describe("Rolle des Ausstellers beim Einlösen", () => {
  test("Upload-URL eines Bearbeiters, Rolle auf Kommentator gesenkt → 403 ohne Version und Datei; zurück → 201", async () => {
    const { put, asset, api, user, token, join, stored } = await setup();
    const anna = user("anna", { projects: { "space-boys": "editor" } });
    const viaToken = token(anna.id);
    const issue = async (request: typeof anna.request) => {
      const res = await request("POST", "/upload-intents", {
        target: { kind: "version", assetId: asset.id },
        path: "bild.png",
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return res.body.url as string;
    };
    const fromSession = await issue(anna.request);
    const fromToken = await issue(viaToken.request);
    const used = await issue(anna.request);
    expect((await put(used, png)).status).toBe(201);
    const versions = async () => (await api("GET", `/assets/${asset.id}/versions`)).body.items;
    const before = stored();

    join(anna, "space-boys", "commenter");
    for (const url of [fromSession, fromToken]) {
      expect(await errorCode(await put(url, png))).toEqual([403, "issuer_not_authorized"]);
    }
    expect(await versions()).toHaveLength(1);
    expect(stored()).toEqual(before);
    // Schon benutzt: `url_used`, aber ohne `details`, solange der Aussteller nicht schreiben darf.
    expect(await json(await put(used, png))).toEqual({
      error: { code: "url_used", message: "Die URL wurde schon benutzt" },
    });

    join(anna, "space-boys", "editor");
    expect((await json(await put(used, png))).error.details).toMatchObject({ kind: "version" });
    expect((await put(fromSession, png)).status).toBe(201);
    expect((await put(fromToken, png)).status).toBe(201);
    expect(await versions()).toHaveLength(3);
  });

  test("Download-URL: Betrachter genügt, ohne Mitgliedschaft 403; ein herabgestufter globaler Admin braucht eine", async () => {
    const { api, asset, user, join, get, upload, db } = await setup();
    const sha = await upload("0123456789", "text/plain");
    await api("POST", `/assets/${asset.id}/versions`, {
      files: [{ path: "a.txt", sha256: sha, role: "main" }],
    });
    const downloadUrl = async (request: ReturnType<typeof user>["request"]) => {
      const res = await request("POST", "/download-urls", {
        assetId: asset.id,
        version: 1,
        path: "a.txt",
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body.url as string;
    };
    const notAuthorized = [403, "issuer_not_authorized"];

    const vera = user("vera", { projects: { "space-boys": "viewer" } });
    const fromViewer = await downloadUrl(vera.request);
    expect((await get(fromViewer)).status).toBe(200);
    removeMember(db, asset.projectId, vera.id);
    expect(await errorCode(await get(fromViewer))).toEqual(notAuthorized);

    const boss = user("boss", { isAdmin: true });
    const fromAdmin = await downloadUrl(boss.request);
    expect((await get(fromAdmin)).status).toBe(200);
    db.$client.prepare("update users set is_admin = 0 where id = ?").run(boss.id);
    expect(await errorCode(await get(fromAdmin))).toEqual(notAuthorized);
    join(boss, "space-boys", "viewer");
    expect((await get(fromAdmin)).status).toBe(200);
  });
});

test("Signaturen stehen weder im Request-Log noch in Fehlermeldungen", async () => {
  let log = "";
  const sink = new Writable({
    write(chunk, _encoding, done) {
      log += chunk;
      done();
    },
  });
  const { put, get, versionIntent, api, asset } = await setup({
    logger: pino({ level: "trace" }, sink),
  });
  const upload = await versionIntent();
  const bodies: string[] = [];
  const send = async (res: Promise<Response>) => bodies.push(await (await res).text());
  await send(put(upload.url, png));
  await send(put(upload.url, png));
  await send(put(withSig(upload.url, `${sigOf(upload.url).slice(0, -1)}x`), png));
  await send(put(upload.url.split("?")[0] ?? "", png));
  const download = (
    await api("POST", "/download-urls", { assetId: asset.id, version: 1, path: "bild.png" })
  ).body;
  await send(get(download.url));
  await send(get(download.url, { Range: "bytes=0-9" }));
  await send(get(withSig(download.url, `${sigOf(download.url).slice(0, -1)}x`)));

  expect(log).toContain("/api/v1/upload-intents/");
  expect(log).toContain("/api/v1/downloads/");
  for (const sig of [sigOf(upload.url), sigOf(download.url)]) {
    expect(log).not.toContain(sig);
    expect(log).not.toContain(sig.slice(0, -1));
    for (const body of bodies) expect(body).not.toContain(sig.slice(0, -1));
  }
  expect(log).not.toContain("sig=");
});

/** Eine andere, gültig aussehende ID derselben Form. */
function newIdLike(id: string) {
  return `${id.slice(0, -1)}${id.endsWith("0") ? "1" : "0"}`;
}

// Hash-Sichtbarkeit (ADR 0008, ADR 0016, #178): `GET /blobs/{sha256}` prüft kein Projekt, nur die Boden-Regel. Das
// trägt nur, wenn man einen SHA-256 ausschließlich aus Antworten kennt, die man sehen durfte. Dieser Test belegt das für
// jede lesende Route der Scope-Tabelle: Ein Betrachter von A bekommt in keiner Antwort einen Blob, den nur B hat. Die
// Routen kommen aus `ROUTE_ACCESS`; eine neue lesende Route ist von selbst dabei.
import sharp from "sharp";
import { describe, expect, test } from "vitest";
import { pathObject } from "./access.ts";
import { ROUTE_ACCESS } from "./scopes.ts";
import { requestFor, TEST_PUBLIC_URL, TEST_TOKEN, testApp } from "./testing.ts";

/** Ein PNG in eigener Farbe, damit jedes Bild (und sein Thumbnail) ein eigener Blob ist. */
const png = (r: number, g: number, b: number) =>
  sharp({ create: { width: 64, height: 48, channels: 3, background: { r, g, b } } })
    .png()
    .toBuffer()
    .then((buffer) => new Uint8Array(buffer));

const blobHashes = (t: ReturnType<typeof testApp>) =>
  new Set(
    (t.db.$client.prepare("SELECT sha256 FROM blobs").all() as { sha256: string }[]).map(
      (row) => row.sha256,
    ),
  );

/**
 * Inhalte in einem Projekt: ein Asset mit Bild (Datei `a.txt` wie der Platzhalter von `requestFor`, als PNG), Status,
 * Tag und Kommentar, ein zweites Asset, ein Set mit zwei Kandidaten (die Wahl im Ziel, der andere als eigenes Asset
 * behalten), ein Folge-Set mit `derivedFrom`. `shade` färbt die Bilder je Projekt anders.
 */
async function fill(t: ReturnType<typeof testApp>, slug: string, shade: number) {
  const image = async (i: number) => t.upload(await png(shade, i * 40, 255 - shade), "image/png");
  const asset = (
    await t.api("POST", "/assets", {
      project: slug,
      name: "Anker",
      tags: ["rost"],
      version: { files: [{ path: "a.txt", sha256: await image(1), role: "main" }] },
    })
  ).body;
  await t.api("POST", `/assets/${asset.id}/versions`, {
    files: [{ path: "a.txt", sha256: await image(2), role: "main" }],
  });
  await t.api("POST", `/assets/${asset.id}/versions/1/status`, { status: "review" });
  const comment = (
    await t.api("POST", `/assets/${asset.id}/comments`, { body: "Mehr Rost", version: 1 })
  ).body;
  await t.api("POST", "/assets", {
    project: slug,
    name: "Kabine",
    version: { files: [{ path: "k.png", sha256: await image(3), role: "main" }] },
  });
  const set = (await t.api("POST", `/projects/${slug}/candidate-sets`, { name: "Lauf" })).body;
  const added = (
    await t.api("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: [
        { files: [{ path: "a.txt", sha256: await image(4), role: "main" }] },
        { files: [{ path: "c.png", sha256: await image(5), role: "main" }] },
      ],
    })
  ).body;
  // #2 als eigenes Asset behalten, #1 nehmen: Die Wahl wird eine Version des Ziels (ein neues Asset, ADR 0020).
  const kept = await t.api("POST", `/candidate-sets/${set.id}/promote`, {
    ids: [added.items[1].id],
    target: { kind: "new-asset", name: "Behalten" },
  });
  const decided = await t.api("PUT", `/candidate-sets/${set.id}/decision`, {
    kind: "picked",
    number: 1,
    makeCurrent: true,
  });
  if (kept.status !== 201 || decided.status !== 200 || !decided.body.target) {
    throw new Error(`Testdaten: Behalten ${kept.status}, Entscheidung ${decided.status}`);
  }
  await t.api("POST", `/projects/${slug}/candidate-sets`, {
    name: "Folge",
    provenance: { derivedFrom: [{ ref: `${slug}/${set.slug}`, number: 1 }] },
  });
  await t.drain(); // Metadaten und Thumbnails
  for (const [name, id] of Object.entries({ asset: asset.id, comment: comment.id, set: set.id })) {
    if (typeof id !== "string") throw new Error(`Testdaten: ${name} nicht angelegt`);
  }
  return {
    project: slug,
    asset: asset.id,
    assetRef: `${slug}/${asset.slug}`,
    candidate_set: set.id,
    setRef: `${slug}/${set.slug}`,
    comment: comment.id,
  };
}

describe("Hash-Sichtbarkeit", () => {
  test("kein SHA-256 eines nur in B vorhandenen Blobs in einer Antwort an einen Betrachter von A", async () => {
    const t = testApp();
    const a = (await t.api("POST", "/projects", { name: "A" })).body;
    await t.api("POST", "/projects", { name: "B" });
    const inA = await fill(t, a.slug, 10);
    const hashesOfA = blobHashes(t);
    const inB = await fill(t, "b", 200);
    const onlyB = [...blobHashes(t)].filter((sha) => !hashesOfA.has(sha));
    // Dateien und Thumbnails von B: zwei Versionen, ein zweites Asset, zwei Kandidaten, je mit Renditions.
    expect(onlyB.length).toBeGreaterThanOrEqual(10);

    const viewer = t.user("vera", { projects: { [a.id]: "viewer" } });
    const reading = [...ROUTE_ACCESS].filter(
      ([key, access]) =>
        key.startsWith("GET ") && typeof access === "object" && access.scopes.includes("read"),
    );
    expect(reading.length).toBeGreaterThan(20);

    /** Alle Anfragen einer Route: Pfadrouten mit Objekten aus A (Assets auch mit dem Set), sonst Listen. */
    function requests(key: string, objects: typeof inA) {
      const access = ROUTE_ACCESS.get(key);
      if (typeof access !== "object") return [];
      if (access.project === "path") {
        const { kind } = pathObject(key.split(" ")[1] ?? "");
        const ids =
          kind === "asset" ? [objects.asset, objects.candidate_set] : [objects[kind] as string];
        return ids.map((id) => requestFor(key, id).path);
      }
      const { path } = requestFor(key);
      return [
        path,
        `${path}?kind=candidate_set`,
        `${path}?project=${objects.project}`,
        `${path}?ref=${encodeURIComponent(objects.assetRef)}`,
        `${path}?ref=${encodeURIComponent(objects.setRef)}`,
      ];
    }

    async function get(headers: Record<string, string>, path: string) {
      const res = await t.app.request(`/api/v1${path}`, { headers });
      const type = res.headers.get("content-type") ?? "";
      const body = type.includes("json") ? await res.text() : "";
      const seen = [body, res.headers.get("etag") ?? "", res.headers.get("location") ?? ""].join(
        "\n",
      );
      return { status: res.status, seen };
    }

    const asViewer = { Cookie: viewer.cookie, Origin: TEST_PUBLIC_URL };
    const leaks: string[] = [];
    let sawA = false;
    for (const [key] of reading) {
      for (const path of requests(key, inA)) {
        const { status, seen } = await get(asViewer, path);
        expect(status, `${key}: ${path}`).toBeLessThan(500);
        for (const sha of onlyB) if (seen.includes(sha)) leaks.push(`${path} nennt ${sha}`);
        if ([...hashesOfA].some((sha) => seen.includes(sha))) sawA = true;
      }
    }
    expect(leaks).toEqual([]);
    // Gegenproben: Der Betrachter sieht Hashes aus A, und dieselben Anfragen mit Objekten aus B nennen dem Admin-Token
    // Hashes aus B (der Test findet also, was er sucht).
    expect(sawA).toBe(true);
    let sawB = false;
    for (const [key] of reading) {
      for (const path of requests(key, inB)) {
        const { seen } = await get({ Authorization: `Bearer ${TEST_TOKEN}` }, path);
        if (onlyB.some((sha) => seen.includes(sha))) sawB = true;
      }
    }
    expect(sawB).toBe(true);
  });
});

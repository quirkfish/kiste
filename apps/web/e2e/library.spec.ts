import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { unwrap } from "@kiste/api";
import type { Locator } from "@playwright/test";
import { seed, seedAsAgent, seedAsHuman, setupAdmin } from "./data.ts";
import { ADMIN_TOKEN, expect, test } from "./fixtures.ts";
import { box, hitRow, libraryFilters } from "./helpers.ts";

const CLI = fileURLToPath(new URL("../../../packages/cli/src/index.ts", import.meta.url));

// Die Zwischenablage gehört der Seite, die kopiert hat; der Test liest sie wieder.
test.use({ permissions: ["clipboard-read", "clipboard-write"] });

const wav = (name: string) => ({
  path: `${name.toLowerCase()}.wav`,
  data: new Blob([`RIFF ${name}`], { type: "audio/wav" }),
});

type Status = "approved" | "review" | "rejected";

/** Die Form einer Marke, wie der Browser sie zeichnet: Kreis, abgerundetes Quadrat oder Quadrat. */
const shapeOf = (mark: Locator) =>
  mark.evaluate((el) => {
    const { width } = el.getBoundingClientRect();
    const radius = Number.parseFloat(getComputedStyle(el).borderTopLeftRadius);
    if (radius >= width / 2) return "circle";
    return radius > 0 ? "rounded square" : "square";
  });

/**
 * Hintergrundmusik für ein Spiel im Weltraum, wie ein Agent sie ablegt: Beschreibung und Tags tragen die Suche. Zwei
 * freigegeben (eines mit zwei der drei gesuchten Wörter), eines in Prüfung, ein Entwurf, eines verworfen.
 */
async function seedMusic(baseURL: string) {
  const data = seed(baseURL);
  await data.createProject("Space Boys");
  const make = async (name: string, description: string, tags: string[], status?: Status) => {
    const asset = await data.createFile("space-boys", name, wav(name), tags);
    unwrap(
      await data.client.api.PATCH("/assets/{id}", {
        params: { path: { id: asset.id } },
        body: { description },
      }),
    );
    if (status) {
      unwrap(
        await data.client.api.POST("/assets/{id}/versions/{n}/status", {
          params: { path: { id: asset.id, n: 1 } },
          body: { status },
        }),
      );
    }
    return asset;
  };
  await make(
    "Hangar-Ambience",
    "Ein ruhiger Ambient-Teppich für den Hangar, Weltraum-Atmosphäre.",
    ["audio/ambient", "ruhig", "weltraum"],
    "approved",
  );
  await make(
    "Lagerhalle-Drone",
    "Drone-Layer für das Lager, klingt nach Weltraum.",
    ["audio/drone"],
    "approved",
  );
  await make(
    "Weltraum-Drone",
    "Dunkler Drone-Layer für Spannungsszenen.",
    ["audio/drone"],
    "review",
  );
  await make("Titelmelodie", "Hauptthema, episch. Hintergrundmusik für den Titelbildschirm.", []);
  await make(
    "Ruhige Wellen",
    "Ruhige Hintergrundmusik, Weltraum, aber viel zu laut.",
    ["audio/ambient"],
    "rejected",
  );
  // Name, Beschreibung und Tags sind sofort durchsuchbar; die Suche wartet trotzdem auf den Stand des Servers.
  await expect
    .poll(async () => (await data.search({ q: "weltraum", match: "any", kind: "any" })).length)
    .toBe(4);
  return data;
}

/** Teilt den angezeigten Befehl in Wörter, wie die Shell es täte: einfache und doppelte Anführungszeichen halten zusammen. */
const wordsOf = (command: string) =>
  [...command.matchAll(/"([^"]*)"|'((?:[^']|'\\'')*)'|(\S+)/g)].map(
    (m) => m[1] ?? m[2]?.replaceAll("'\\''", "'") ?? m[3] ?? "",
  );

/** Führt den angezeigten Befehl mit der echten CLI aus (`--json`) und liefert die Namen der Treffer in ihrer Reihenfolge. */
async function namesFromCli(command: string, server: string) {
  const [kiste, ...args] = wordsOf(command);
  expect(kiste).toBe("kiste");
  const { stdout } = await promisify(execFile)(process.execPath, [CLI, ...args, "--json"], {
    env: { ...process.env, KISTE_SERVER: server, KISTE_TOKEN: ADMIN_TOKEN },
  });
  return (JSON.parse(stdout).items as { name: string }[]).map((hit) => hit.name);
}

test("library: search by need finds assets with only some of the words, approved first; the agent command asks the same", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(60_000); // Der Start der echten CLI kommt dazu.
  await setupAdmin(page);
  await seedMusic(baseURL);

  // Mit Suchbegriff gilt sonst die Relevanz (#319); dieser Test prüft „Freigegebene zuerst“.
  await page.goto("/bibliothek?sort=approved");
  const names = page.locator("main [data-hit-name]");
  await expect(names).toHaveCount(4); // das verworfene Asset ist ausgeblendet
  await page
    .getByRole("searchbox", { name: "Search text" })
    .fill("Hintergrundmusik ruhig Weltraum");
  await expect(page).toHaveURL(/\/bibliothek\?.*q=Hintergrundmusik(\+|%20)ruhig(\+|%20)Weltraum/);

  // Das Asset mit zwei der drei Wörter steht vorn (freigegeben, mehr Wörter), dann das mit einem, dann in Prüfung, dann der Entwurf.
  await expect(names).toHaveText([
    "Hangar-Ambience",
    "Lagerhalle-Drone",
    "Weltraum-Drone",
    "Titelmelodie",
  ]);
  const hangar = hitRow(page, "Hangar-Ambience");
  await expect(hangar.locator("mark").first()).toBeVisible();
  await expect(hangar.getByText(/^Matches in .*description/)).toBeVisible();
  await expect(hangar.getByText("Approved")).toBeVisible();
  await expect(hitRow(page, "Titelmelodie").getByText("Draft")).toBeVisible();
  // Das verworfene Asset trifft sogar alle drei Wörter, bleibt aber ausgeblendet; der Hinweis sagt es.
  await expect(page.getByText("1 rejected hit hidden")).toBeVisible();
  await expect(page.getByText("2 approved")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sort by: Approved first" })).toBeVisible();

  // Der angezeigte Befehl fragt dasselbe: Die echte CLI liefert damit dieselben Treffer in derselben Reihenfolge (die
  // Oberfläche blendet nur das verworfene aus, das die CLI wie die API ans Ende stellt).
  const command = await page
    .getByRole("region", { name: "Agent view" })
    .locator("code")
    .innerText();
  expect(command).toBe(
    'kiste search "Hintergrundmusik ruhig Weltraum" --any --sort approved --kind any',
  );
  const fromCli = await namesFromCli(command, baseURL);
  expect(fromCli.slice(0, -1)).toEqual(await names.allTextContents());
  expect(fromCli.at(-1)).toBe("Ruhige Wellen");
});

test("library: select hits, copy the references, download one; the brief takes the references", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seedMusic(baseURL);
  await page.goto("/bibliothek?q=weltraum");
  await expect(page.locator("main [data-hit-name]")).toHaveCount(3);

  await page.getByRole("checkbox", { name: "Select Hangar-Ambience" }).check();
  const bar = page.getByRole("region", { name: "Selection" });
  await expect(bar.getByText("1 selected")).toBeVisible();
  // Ein Asset: Herunterladen liefert die Hauptdatei.
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    bar.getByRole("link", { name: "Download" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("hangar-ambience.wav");

  await page.getByRole("checkbox", { name: "Select Weltraum-Drone" }).check();
  await expect(bar.getByText("2 selected")).toBeVisible();
  await expect(bar.getByRole("link", { name: "Download" })).toBeHidden();
  await expect(bar.getByRole("button", { name: "Download" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await bar.getByRole("button", { name: "Copy reference" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "space-boys/hangar-ambience\nspace-boys/weltraum-drone",
  );

  // „Nichts Passendes dabei?“: ein Brief aus Suchtext und Referenzen, bearbeitbar, kopierbar; Kiste startet nichts.
  const brief = page.getByRole("textbox", { name: "Brief" });
  await expect(brief).toHaveValue(
    [
      "Create a new asset: weltraum",
      "References (for orientation, do not copy): space-boys/hangar-ambience, space-boys/weltraum-drone",
      'Deliver the results as a candidate set in Kiste: kiste set create space-boys "<name>, run 1"',
    ].join("\n"),
  );
  await brief.fill("Meine Fassung");
  await page.getByRole("button", { name: "Copy brief" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("Meine Fassung");
  await expect(page.getByText("Nothing is assigned or started.")).toBeVisible();

  await bar.getByRole("button", { name: "Clear selection" }).click();
  await expect(bar).toBeHidden();
});

test("library: usable with the keyboard alone — search, hits, selection, preview with the space bar", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seedMusic(baseURL);
  await page.goto("/bibliothek?view=list&sort=approved");
  const names = page.locator("main [data-hit-name]");
  await expect(names).toHaveCount(4);

  // ⌘K/Strg+K ins Suchfeld, ↓ zu den Treffern.
  await page.keyboard.press("Control+K");
  await page.keyboard.type("weltraum");
  await expect(names).toHaveCount(3);
  await page.keyboard.press("ArrowDown");
  await expect(names.first()).toBeFocused();

  // x wählt aus und sagt es an; j zieht den Fokus zum nächsten Treffer.
  await page.keyboard.press("x");
  const bar = page.getByRole("region", { name: "Selection" });
  await expect(bar.getByText("1 selected")).toBeVisible();
  await expect(
    page.locator("[aria-live]", { hasText: "1 selected: Hangar-Ambience" }),
  ).toBeAttached();
  await page.keyboard.press("j");
  await expect(names.nth(1)).toBeFocused();
  await expect(hitRow(page, "Lagerhalle-Drone")).toHaveAttribute("aria-current", "true");
  await expect(hitRow(page, "Hangar-Ambience")).not.toHaveAttribute("aria-current", "true");

  // Die Leertaste zeigt die Vorschau des Treffers am Cursor, der Fokus bleibt in der Liste; Esc schließt sie.
  await page.keyboard.press(" ");
  const preview = page.getByRole("complementary", { name: "Preview" });
  await expect(preview.getByRole("heading", { name: "Lagerhalle-Drone" })).toBeVisible();
  await expect(names.nth(1)).toBeFocused();
  await page.keyboard.press("k");
  await expect(preview.getByRole("heading", { name: "Hangar-Ambience" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(preview).toBeHidden();

  // Der Knopf in der Zeile öffnet die Vorschau mit Fokus darin; Esc bringt ihn zum Knopf zurück.
  const opener = page.getByRole("button", { name: "Preview of Weltraum-Drone" });
  await opener.focus();
  await page.keyboard.press("Enter");
  await expect(preview.getByRole("heading", { name: "Weltraum-Drone" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(preview).toBeHidden();
  await expect(opener).toBeFocused();

  // Enter auf dem Link öffnet das Asset.
  await names.first().focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/p\/space-boys\/a\/hangar-ambience$/);
});

test("library: recently viewed shows the assets opened last, only without a search text", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seedMusic(baseURL);

  await page.goto("/bibliothek");
  await expect(page.locator("main [data-hit-name]")).toHaveCount(4);
  await expect(page.getByRole("region", { name: "Recently viewed" })).toBeHidden();

  // Das Asset öffnen, dann zurück: Die Asset-Seite hat es sich gemerkt.
  await hitRow(page, "Titelmelodie").getByRole("link", { name: "Titelmelodie" }).click();
  await expect(page.getByRole("heading", { name: "Titelmelodie", level: 1 })).toBeVisible();
  await page.goBack();
  const recent = page.getByRole("region", { name: "Recently viewed" });
  await expect(recent.getByRole("link", { name: "Titelmelodie" })).toHaveAttribute(
    "href",
    "/p/space-boys/a/titelmelodie",
  );
  await page.getByRole("searchbox", { name: "Search text" }).fill("weltraum");
  await expect(recent).toBeHidden();
});

test("library: a page of sets needs no request per set; the creator shows by shape, the pick comes with the hit", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(60_000);
  await setupAdmin(page);
  const admin = seed(baseURL);
  await admin.createProject("Space Boys");
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const rainer = await seedAsHuman(page, baseURL);
  // Je ein Asset von Mensch, Agent und Admin-Token (ohne Benutzer); dazu ein Set des Agenten mit fünf Kandidaten, von
  // denen er #3 als Favoriten gesetzt hat (ADR 0020): Das ist die Wahl, und ihr Ziel ist ein Asset mehr in der Liste.
  await rainer.createNote("space-boys", "Rainer-Notiz");
  await comfy.createNote("space-boys", "Agent-Notiz");
  await admin.createNote("space-boys", "Token-Notiz");
  const { set } = await comfy.createCandidateSet("space-boys", "Wing", 5);
  await comfy.setFavorite(set.id, 3);

  const setRequests: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/v1/candidate-sets/")) setRequests.push(pathname);
  });
  await page.goto("/bibliothek?view=list");
  await expect(page.locator("main [data-hit-name]")).toHaveCount(5);

  // Tabelle: eine Spalte „Creator“; der Agent ist ein abgerundetes Quadrat, der Mensch ein Kreis, ohne Benutzer fehlt die Marke.
  await expect(page.getByRole("columnheader", { name: "Creator" })).toBeVisible();
  const agentMark = hitRow(page, "Agent-Notiz").getByRole("img", { name: "Agent" });
  await expect(hitRow(page, "Agent-Notiz").getByText("ComfyUI")).toBeVisible();
  expect(await shapeOf(agentMark)).toBe("rounded square");
  const humanMark = hitRow(page, "Rainer-Notiz").getByRole("img", { name: "Person" });
  await expect(hitRow(page, "Rainer-Notiz").getByText("E2E Admin")).toBeVisible();
  expect(await shapeOf(humanMark)).toBe("circle");
  await expect(hitRow(page, "Token-Notiz").getByRole("img")).toHaveCount(0);
  // Das Set trägt den Ersteller seines ersten Kandidaten und die Wahl; ohne Entscheidung ist sie der Favorit des Agenten.
  const wing = hitRow(page, "Wing").filter({ hasText: "Candidate set" });
  await expect(wing.getByRole("img", { name: "Agent" })).toBeVisible();
  await expect(wing.getByText("Agent's favorite: #3")).toBeVisible();
  await expect(wing.getByText(/Picked/)).toHaveCount(0);

  // Das Raster zeigt den Ersteller ebenso.
  await page.getByRole("radio", { name: "Grid" }).click();
  await expect(page).toHaveURL(/\/bibliothek$/);
  const card = hitRow(page, "Agent-Notiz");
  await expect(card.getByText("ComfyUI")).toBeVisible();
  expect(await shapeOf(card.getByRole("img", { name: "Agent" }))).toBe("rounded square");
  expect(await shapeOf(hitRow(page, "Rainer-Notiz").getByRole("img", { name: "Person" }))).toBe(
    "circle",
  );

  // Die Vorschau eines Sets kommt aus dem Treffer, und auf keiner dieser Seiten gab es eine Anfrage je Set.
  await page.getByRole("radio", { name: "List" }).click();
  await wing.getByRole("button", { name: "Preview of Wing" }).click();
  const preview = page.getByRole("complementary", { name: "Preview" });
  await expect(preview.getByText("Agent's favorite: #3")).toBeVisible();
  await expect(preview.getByText("ComfyUI")).toBeVisible();
  expect(setRequests).toEqual([]);
});

test("library: the preview shows an image, text, a 3D model and the number of candidates of a set", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(90_000); // Hintergrund-Jobs und WebGL brauchen auf dem langsamen Runner Zeit.
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Boys");
  await data.createImage("space-boys", "Hull", ["schiff"]);
  await data.createNote("space-boys", "Notiz");
  await data.createBox("space-boys", "Quader");
  await data.createCandidateSet("space-boys", "Wing", 5);
  // Prompt und Thumbnail kommen aus Hintergrund-Jobs.
  await expect.poll(async () => (await data.search({ q: "spaceship" })).length).toBe(1);
  await expect
    .poll(async () => (await data.search({ q: "hull" }))[0]?.thumbnailSha256)
    .toBeTruthy();

  await page.goto("/bibliothek?view=list");
  await expect(page.locator("main [data-hit-name]")).toHaveCount(4);
  const preview = page.getByRole("complementary", { name: "Preview" });
  const open = (name: string) => page.getByRole("button", { name: `Preview of ${name}` }).click();

  // Bild: das Bild selbst, Maße und Prompt aus den ausgelesenen Metadaten, die Referenz zum Kopieren.
  await open("Hull");
  const image = preview.getByRole("img", { name: "Hull" });
  await expect
    .poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth), { timeout: 20_000 })
    .toBeGreaterThan(0);
  // Das Bild steht auf der Bühne (ADR 0029, Abschnitt 5): dunkel und neutral, auch im hellen Theme.
  const stage = preview.locator("[data-slot=stage]");
  await expect(stage.getByRole("img", { name: "Hull" })).toBeVisible();
  expect(await stage.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
    "rgb(13, 13, 15)",
  );
  await expect(
    preview.getByText("lowpoly spaceship hull, orange paint, studio light"),
  ).toBeVisible();
  await expect(preview.getByText("space-boys/hull")).toBeVisible();
  await preview.getByRole("button", { name: "Copy reference" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("space-boys/hull");

  // Text: die ersten Zeilen.
  await open("Notiz");
  await expect(preview.getByRole("heading", { name: "Notiz" })).toBeVisible();
  await expect(preview.locator("pre")).toHaveText("Notiz");
  // Text bleibt Lesefläche in der Hülle, ohne Bühne.
  await expect(preview.locator("[data-slot=stage]")).toHaveCount(0);

  // 3D: der vorhandene Viewer, klein und mit laufendem Turntable.
  await open("Quader");
  await expect(preview.getByRole("application")).toBeVisible({ timeout: 20_000 });
  await expect(preview.locator("[data-slot=stage][role=application]")).toBeVisible();
  await expect(preview.getByRole("button", { name: "Turntable" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect((await box(preview.getByRole("application"))).height).toBeLessThanOrEqual(260);

  // Set: die Zahl der Kandidaten (aus dem Treffer; ohne Favorit keine Wahl), der Link führt zur Seite des Sets.
  await open("Wing");
  await expect(preview.getByText("5 candidates", { exact: true })).toBeVisible();
  await expect(hitRow(page, "Wing").getByText(/Picked/)).toHaveCount(0);
  await preview.getByRole("link", { name: "Open contact sheet" }).click();
  await expect(page).toHaveURL(/\/p\/space-boys\/sets\/wing$/);
});

test("library: grid view, the kind of hits and the facets live in the address", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = await seedMusic(baseURL);
  await data.createCandidateSet("space-boys", "Wing", 3);

  await page.goto("/bibliothek?view=list");
  await expect(page.getByRole("table", { name: "Hits" })).toBeVisible();
  await expect(hitRow(page, "Wing").getByText("Candidate set")).toBeVisible();

  await page.getByRole("radio", { name: "Grid" }).click();
  await expect(page).toHaveURL(/\/bibliothek$/);
  await expect(page.getByRole("table")).toBeHidden();
  await expect(hitRow(page, "Hangar-Ambience").getByText("Approved")).toBeVisible();
  await hitRow(page, "Weltraum-Drone").getByRole("checkbox").check();
  await expect(
    page.getByRole("region", { name: "Selection" }).getByText("1 selected"),
  ).toBeVisible();

  await (await libraryFilters(page))
    .getByRole("radiogroup", { name: "Kind" })
    .getByRole("radio", { name: "Sets", exact: true })
    .click();
  await expect(page).toHaveURL(/\/bibliothek\?kind=candidate_set$/);
  await expect(page.locator("main [data-hit-name]")).toHaveText(["Wing"]);
  await page.reload();
  await expect(page.getByRole("button", { name: "Remove filter Kind: Sets" })).toBeVisible();
  await expect(page.locator("main [data-hit-name]")).toHaveText(["Wing"]);
});

test("library on a phone: a list instead of a table, the preview is a sheet from below, nothing scrolls sideways", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setupAdmin(page);
  await seedMusic(baseURL);
  await page.goto("/bibliothek?q=weltraum&view=list");
  await expect(page.locator("main [data-hit-name]")).toHaveCount(3);
  const overflows = () =>
    page.evaluate(() => document.querySelector("main")?.scrollWidth !== window.innerWidth);
  expect(await overflows()).toBe(false);

  // Eine Spalte: keine Kopfzeile, Name und Status stehen untereinander.
  await expect(page.getByRole("columnheader")).toHaveCount(0);
  const hangar = hitRow(page, "Hangar-Ambience");
  const name = await box(hangar.getByRole("link", { name: "Hangar-Ambience" }));
  const status = await box(hangar.getByText("Approved"));
  expect(Math.abs(name.x - status.x)).toBeLessThan(2);
  expect(status.y).toBeGreaterThan(name.y);
  // Die Ziele sind auch auf dem Handy mindestens 44 px groß.
  const checkbox = await box(hangar.getByRole("checkbox").locator(".."));
  expect(checkbox.width).toBeGreaterThanOrEqual(44);
  expect(checkbox.height).toBeGreaterThanOrEqual(44);

  // Die Vorschau kommt als Blatt von unten, über die ganze Breite; ein Tipp daneben schließt sie.
  await page.getByRole("button", { name: "Preview of Hangar-Ambience" }).click();
  const preview = page.getByRole("complementary", { name: "Preview" });
  await expect(preview.getByRole("heading", { name: "Hangar-Ambience" })).toBeVisible();
  const sheet = await box(preview);
  expect(sheet.x).toBeLessThan(1);
  expect(sheet.width).toBeGreaterThan(388);
  expect(sheet.y + sheet.height).toBeGreaterThan(843);
  expect(sheet.height).toBeLessThanOrEqual(844 * 0.85 + 1);
  expect(await overflows()).toBe(false);
  await page.mouse.click(195, 30);
  await expect(preview).toBeHidden();
});

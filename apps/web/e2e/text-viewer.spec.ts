import { once } from "node:events";
import { createWriteStream, mkdtempSync, openAsBlob, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";

const viewerOf = (page: Page) => page.getByRole("region", { name: "Text viewer" });
const contentOf = (page: Page, file: string) =>
  page.getByRole("region", { name: `Content of ${file}` });
const text = (content: string, type = "text/plain") => new Blob([content], { type });

/** Alle Anfragen der Seite, um am Ende zu prüfen, dass keine den eigenen Server verlässt (N-5). */
function recordRequests(page: Page) {
  const urls: string[] = [];
  page.context().on("request", (request) => urls.push(request.url()));
  return {
    urls,
    foreign: (baseURL: string) =>
      urls.filter(
        (url) => !/^(data|blob):/.test(url) && new URL(url).origin !== new URL(baseURL).origin,
      ),
  };
}

/** Meldungen, die das Skript aus Nutzer-Markdown auslösen würde: `alert`-Dialoge, Fehler auf der Konsole. */
function recordDialogs(page: Page) {
  const dialogs: string[] = [];
  page.on("dialog", async (dialog) => {
    dialogs.push(dialog.message());
    await dialog.dismiss();
  });
  return dialogs;
}

/**
 * Wie lange die Seite am Stück nichts tun konnte: der längste Long Task (ms, Aufgaben ab 50 ms) seit dem Laden der
 * Seite, auch während sie startet. Die Messung beginnt vor der Navigation, daher vor `page.goto` aufrufen.
 * `reset()` beginnt eine neue Messung: Aufgaben, die vorher begannen, zählen nicht mehr (auch wenn der Browser sie
 * erst danach meldet).
 */
async function trackLongTasks(page: Page) {
  await page.addInitScript(() => {
    const w = window as { __longest?: number; __since?: number; __flush?: () => void };
    w.__longest = 0;
    w.__since = 0;
    const record = (entries: PerformanceEntryList) => {
      for (const entry of entries)
        if (entry.startTime >= (w.__since ?? 0))
          w.__longest = Math.max(w.__longest ?? 0, entry.duration);
    };
    const observer = new PerformanceObserver((list) => record(list.getEntries()));
    observer.observe({ type: "longtask", buffered: true });
    // Auch Aufgaben, die der Browser noch nicht gemeldet hat, gehören zur Messung.
    w.__flush = () => record(observer.takeRecords());
  });
  const longest = () =>
    page.evaluate(() => {
      const w = window as { __longest?: number; __flush?: () => void };
      w.__flush?.();
      return w.__longest ?? 0;
    });
  const reset = () =>
    page.evaluate(() => {
      const w = window as { __longest?: number; __since?: number; __flush?: () => void };
      w.__flush?.();
      w.__longest = 0;
      w.__since = performance.now();
    });
  return Object.assign(longest, { reset });
}

/**
 * So lange darf die Seite höchstens am Stück stehen: Klicks und Eingaben bleiben spürbar flüssig.
 *
 * Long Tasks messen Wanduhrzeit, also auch, wie schnell der Rechner ist und was er nebenbei tut. Lokal dauert die
 * längste Aufgabe beim Laden der großen Datei rund 100 ms, beim Einfärben unter 100 ms; bei auf ein Sechstel
 * gedrosselter CPU sind es rund 400 ms, das deckt einen langsameren Rechner ab. Der NAS-Runner der CI ist um ein
 * Mehrfaches langsamer (das Umschalten unten: lokal rund 110 ms, dort über 500 ms) und zeitweise ausgelastet; die
 * Grenze riss dort einmal mit 843 ms, ohne dass der Viewer etwas falsch machte. Dort gilt deshalb dieselbe Grenze wie für
 * das Umschalten (2 s): Gemessen an der Geschwindigkeit des Runners ist sie etwa so streng wie 500 ms auf einem schnellen
 * Rechner, und die Fehler, gegen die der Test schützt, kosten ein Vielfaches (die ganze Datei sind rund 48-mal so viele
 * Zeilen; die YAML-Datei unten einzufärben dauert lokal rund 1,5 s, am Stück stünde die Seite so lange).
 *
 * Wiederholtes Messen und die kürzeste oder mittlere Messung werten wäre die Alternative, misst hier aber etwas
 * anderes: Ein zweites Laden ist warm (Code-Cache des Browsers), lokal ohne Aufgabe über 50 ms statt rund 100 ms beim
 * ersten.
 */
const MAX_LONG_TASK_MS = process.env.CI ? 2_000 : 500;

/**
 * Obergrenze für einen einzelnen, nicht aufteilbaren Handgriff auf einer großen Seite: den Umbruch umschalten, eine
 * Layout-Berechnung über rund 8 600 Zeilen (der Viewer färbt dabei nichts neu und rendert keine Zeile erneut). Das
 * dauert lokal rund 110 ms, auf dem langsamen NAS-Runner der CI aber ein Mehrfaches (einmal über 500 ms), ohne dass
 * der Viewer etwas falsch macht. Die Grenze fängt daher nur ein echtes Einfrieren (Sekunden), etwa wenn der Umbruch
 * den ganzen Text neu einfärbte; ob das Laden selbst die Seite anhält, prüft `MAX_LONG_TASK_MS`.
 */
const MAX_TOGGLE_TASK_MS = 2_000;

const MARKDOWN = `# Release notes

<script>window.__pwned = "script"; alert("script")</script>

<img src="x" onerror="window.__pwned = 'onerror'; alert('onerror')">

[Click me](javascript:window.__pwned='link')

![Tracking pixel](https://tracker.example/pixel.png)

See the [docs](https://example.com/docs) or [write us](mailto:team@example.com).

| Part | Count |
| ---- | ----- |
| Hull | 2     |

- [x] done
- [ ] open
`;

test("text viewer: Markdown renders without running scripts, event handlers or javascript: links, and loads no images", async ({
  page,
  baseURL,
}) => {
  const requests = recordRequests(page);
  const dialogs = recordDialogs(page);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Docs");
  await data.createFile("docs", "Notes", {
    path: "notes.md",
    data: text(MARKDOWN, "text/markdown; charset=utf-8"),
  });

  await page.goto("/p/docs/a/notes");
  const viewer = viewerOf(page);
  await expect(viewer.getByRole("heading", { name: "Release notes", level: 1 })).toBeVisible();

  // Rohes HTML erscheint als Text, nicht als Element.
  await expect(viewer.getByText(`<script>window.__pwned = "script"`)).toBeVisible();
  await expect(viewer.getByText(`<img src="x" onerror=`)).toBeVisible();
  await expect(viewer.locator("script, img, iframe, object, embed, [onerror]")).toHaveCount(0);

  // Ein `javascript:`-Link ist kein Link; Web-Adressen sind Links ohne Referrer und mit `noopener`.
  await expect(viewer.getByText("Click me")).toBeVisible();
  await expect(viewer.getByRole("link", { name: "Click me" })).toHaveCount(0);
  await expect(viewer.locator("a[href^='javascript:' i]")).toHaveCount(0);
  const docs = viewer.getByRole("link", { name: "docs" });
  await expect(docs).toHaveAttribute("href", "https://example.com/docs");
  await expect(docs).toHaveAttribute("rel", /noopener/);
  await expect(docs).toHaveAttribute("target", "_blank");
  await expect(viewer.getByRole("link", { name: "write us" })).toHaveAttribute(
    "href",
    "mailto:team@example.com",
  );

  // Das Bild lädt nicht; es bleibt ein Link mit dem Alternativtext.
  const pixel = viewer.getByRole("link", { name: "Tracking pixel" });
  await expect(pixel).toHaveAttribute("href", "https://tracker.example/pixel.png");
  await expect(pixel).toHaveAttribute("title", /not loaded/);

  // GFM: Tabelle und Aufgabenliste.
  await expect(viewer.getByRole("table")).toBeVisible();
  await expect(viewer.getByRole("cell", { name: "Hull" })).toBeVisible();
  await expect(viewer.locator("input[type=checkbox]")).toHaveCount(2);

  // Auch nach dem Umschalten auf den Quelltext (der als Text erscheint) und zurück läuft nichts.
  const source = page.getByRole("button", { name: "Source" });
  await expect(source).toHaveAttribute("aria-pressed", "false");
  await source.click();
  await expect(source).toHaveAttribute("aria-pressed", "true");
  await expect(contentOf(page, "notes.md").getByText("# Release notes")).toBeVisible();
  await expect(contentOf(page, "notes.md").locator("script, img")).toHaveCount(0);
  await source.click();
  await expect(viewer.getByRole("heading", { name: "Release notes" })).toBeVisible();

  expect(await page.evaluate(() => (window as { __pwned?: string }).__pwned)).toBeUndefined();
  expect(dialogs).toEqual([]);
  expect(errors).toEqual([]);
  expect(requests.foreign(baseURL)).toEqual([]);
});

const LONG_MARKDOWN = `# Guide

[Jump to the end](#the-end), and a footnote[^1].

${Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1} of filler text.`).join("\n\n")}

## The end

Back to the [top](#guide).

[^1]: The footnote text.
`;

test("text viewer: Markdown links to headings and footnotes jump within the document and leave the address alone", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Docs");
  await data.createFile("docs", "Guide", {
    path: "guide.md",
    data: text(LONG_MARKDOWN, "text/markdown; charset=utf-8"),
  });

  await page.goto("/p/docs/a/guide");
  const viewer = viewerOf(page);
  const top = viewer.getByRole("heading", { name: "Guide", level: 1 });
  const end = viewer.getByRole("heading", { name: "The end", level: 2 });
  await expect(top).toBeInViewport();
  await expect(end).not.toBeInViewport();
  const address = page.url();

  // Ein Link auf eine Überschrift scrollt dorthin (die Seite scrollt in `main`), setzt den Fokus und ändert nichts an der Adresse.
  await viewer.getByRole("link", { name: "Jump to the end" }).click();
  await expect(end).toBeInViewport();
  await expect(end).toBeFocused();
  await expect(top).not.toBeInViewport();
  expect(page.url()).toBe(address);
  await viewer.getByRole("link", { name: "top" }).click();
  await expect(top).toBeInViewport();
  expect(page.url()).toBe(address);

  // Fußnoten: Verweis hin, Rückverweis zurück.
  const reference = viewer.locator("a[data-footnote-ref]");
  const footnote = viewer.locator("li#user-content-fn-1");
  await reference.click();
  await expect(footnote).toBeInViewport();
  await expect(footnote).toContainText("The footnote text.");
  await expect(top).not.toBeInViewport();
  await viewer.getByRole("link", { name: "Back to reference 1" }).click();
  await expect(reference).toBeInViewport();
  expect(page.url()).toBe(address);
  // Nichts davon hat die Seite verlassen: Der Viewer steht noch da.
  await expect(top).toBeVisible();
});

const SCENE = `[gd_scene load_steps=2 format=3 uid="uid://b6k1x"]

[ext_resource type="Script" path="res://player.gd" id="1_abc"]

[node name="Player" type="CharacterBody3D"]
script = ExtResource("1_abc")
`;

test("text viewer: a .tscn file is highlighted with line numbers, in the light and the dark theme", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Game");
  // Der Server kennt für `.tscn` keinen eigenen MIME-Typ; die Endung entscheidet.
  const asset = await data.createFile("game", "Level", {
    path: "level.tscn",
    data: text(SCENE, "application/octet-stream"),
  });
  expect(asset.type).toBe("text");

  await page.goto("/p/game/a/level");
  const content = contentOf(page, "level.tscn");
  const keyword = content.locator(".code-token", { hasText: /^gd_scene$/ });
  await expect(keyword).toBeVisible();
  await expect(keyword).toHaveCSS("color", "rgb(215, 58, 73)");

  // Die Nummern sind ein CSS-Zähler: Ausgewählter und damit kopierter Text enthält sie nicht.
  await expect(viewerOf(page).getByText("6 lines")).toBeVisible();
  expect(
    await content.locator("code").evaluate((code) => {
      getSelection()?.selectAllChildren(code);
      return getSelection()?.toString();
    }),
  ).toBe(SCENE.trimEnd());

  // Dunkles Farbschema: dieselben Token, andere Farbe, ohne neu einzufärben.
  await page.getByRole("button", { name: "Toggle light/dark" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(keyword).toHaveCSS("color", "rgb(249, 117, 131)");

  // Auch Zeichenketten bekommen ihre Farbe (hier der Pfad der Ressource), nicht nur Schlüsselwörter.
  await expect(content.locator(".code-token", { hasText: /res:\/\/player\.gd/ })).toHaveCSS(
    "color",
    "rgb(121, 184, 255)",
  );
});

test("text viewer: a README.markdown uploaded as application/octet-stream is a text asset rendered as Markdown", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Docs");
  // Ohne passenden MIME-Typ entscheidet die Endung; `.markdown` ist wie `.md` ein Text.
  const asset = await data.createFile("docs", "Readme", {
    path: "README.markdown",
    data: text("# Hello Kiste\n\nA *short* note.\n", "application/octet-stream"),
  });
  expect(asset.type).toBe("text");

  await page.goto("/p/docs/a/readme");
  await expect(
    viewerOf(page).getByRole("heading", { name: "Hello Kiste", level: 1 }),
  ).toBeVisible();
});

test("text viewer: single-line JSON is indented, copy gives the indented text, invalid JSON stays as it is", async ({
  page,
  baseURL,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Data");
  await data.createFile("data", "Config", {
    path: "config.json",
    data: text(
      `{"name":"hull","seed":12345678901234567890,"tags":["a","b"],"empty":{}}`,
      "application/json",
    ),
  });
  await data.createFile("data", "Broken", {
    path: "broken.json",
    data: text(`{"name":"hull",}`, "application/json"),
  });

  await page.goto("/p/data/a/config");
  const content = contentOf(page, "config.json");
  await expect(viewerOf(page).getByText("9 lines")).toBeVisible();
  // Die Zahl bleibt, wie sie geschrieben steht (`JSON.stringify(JSON.parse(…))` machte 12345678901234567000 daraus).
  await expect(content.locator(".code-line").nth(2)).toContainText(`"seed": 12345678901234567890,`);
  await expect(content.locator(".code-line").nth(7)).toContainText(`"empty": {}`);

  await page.getByRole("button", { name: "Copy text" }).click();
  await expect(page.getByText("Copied", { exact: true })).toBeAttached();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    [
      "{",
      `  "name": "hull",`,
      `  "seed": 12345678901234567890,`,
      `  "tags": [`,
      `    "a",`,
      `    "b"`,
      `  ],`,
      `  "empty": {}`,
      "}",
    ].join("\n"),
  );

  await page.goto("/p/data/a/broken");
  await expect(viewerOf(page).getByText("1 line", { exact: true })).toBeVisible();
  await expect(contentOf(page, "broken.json").locator(".code-line")).toHaveText(`{"name":"hull",}`);
});

/** Schreibt eine Textdatei von mindestens `bytes` Byte aus Zeilen von 122 Byte in `path`. */
async function writeLines(path: string, bytes: number) {
  const out = createWriteStream(path);
  let written = 0;
  for (let n = 1; written < bytes; n++) {
    const line = `line ${String(n).padStart(7, "0")} ${"lorem ipsum dolor sit amet ".repeat(4)}\n`;
    written += line.length;
    if (!out.write(line)) await once(out, "drain");
  }
  out.end();
  await once(out, "finish");
  return written;
}

test("text viewer: a 50 MB text file loads only its first 1 MB and the page stays responsive", async ({
  page,
  baseURL,
}) => {
  // 50 MB schreiben und hochladen dauert auf dem langsamen NAS-Runner deutlich länger als die 30 s eines Tests.
  test.setTimeout(120_000);
  const longestTask = await trackLongTasks(page);
  const responses: { status: number; range: string | undefined; length: string | undefined }[] = [];
  page.on("response", (response) => {
    if (response.url().endsWith("/files/huge.txt")) {
      responses.push({
        status: response.status(),
        range: response.request().headers().range,
        length: response.headers()["content-length"],
      });
    }
  });

  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Logs");
  // Nicht in `test-results`: Das leert jeder Lauf zu Beginn, auch wenn gerade ein zweiter läuft.
  const dir = mkdtempSync(join(tmpdir(), "kiste-e2e-huge-"));
  try {
    const file = join(dir, "huge.txt");
    const size = await writeLines(file, 50_000_000);
    const blob = await openAsBlob(file, { type: "text/plain" });
    expect(blob.size).toBe(size);
    await data.createFile("logs", "Huge", { path: "huge.txt", data: blob });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const started = Date.now();
  await page.goto("/p/logs/a/huge");
  const viewer = viewerOf(page);
  await expect(
    viewer.getByText(/Only the first 1 MB of this 4\d\.\d MB file are shown/),
  ).toBeVisible();
  const content = contentOf(page, "huge.txt");
  await expect(content.locator(".code-line").first()).toContainText("line 0000001 lorem ipsum");
  const shown = await content.locator(".code-line").count();
  // 1 MB sind knapp 8 600 Zeilen von 122 Byte; nicht die 410 000 der ganzen Datei.
  expect(shown).toBeGreaterThan(8_000);
  expect(shown).toBeLessThan(9_000);
  expect(Date.now() - started).toBeLessThan(10_000);

  // Nur der Anfang ging über die Leitung: ein Range-Request, 206, 1 MiB.
  expect(responses).toEqual([{ status: 206, range: "bytes=0-1048575", length: "1048576" }]);
  await expect(viewer.getByRole("link", { name: "Download" })).toHaveAttribute(
    "href",
    /\/versions\/1\/files\/huge\.txt$/,
  );

  // Laden und Anzeigen des Anfangs (die Datei ist Klartext, gefärbt wird nichts): Die Seite stand nie lange still.
  expect(await longestTask()).toBeLessThan(MAX_LONG_TASK_MS);

  // Die Seite bleibt bedienbar: Umbruch umschalten wirkt sofort. Das ist eine einmalige Layout-Berechnung über alle
  // Zeilen und wird getrennt gemessen, damit sie das Laden nicht mit ihrer Dauer auf einem langsamen Runner belastet.
  await longestTask.reset();
  const wrap = page.getByRole("button", { name: "Wrap lines" });
  const before = await wrap.getAttribute("aria-pressed");
  await wrap.click();
  await expect(wrap).not.toHaveAttribute("aria-pressed", before ?? "");
  expect(await longestTask()).toBeLessThan(MAX_TOGGLE_TASK_MS);
});

/** Prosa ohne Zeichen, die YAML oder Markdown etwas bedeuten, in Zeilen der Länge `width`. */
const prose = (width: number, seed: number) => {
  const words = ["lorem", "ipsum", "dolor", "sit", "amet", "consectetur", "adipiscing", "elit"];
  let line = "";
  for (let i = seed; line.length < width; i++) line += `${words[i % words.length]} `;
  return line.slice(0, width).trim();
};
/** Markdown mit dichter Auszeichnung: Betonung, Code, Links, Durchgestrichenes. */
const dense = (width: number) => {
  const parts = ["*em*", "**strong**", "`code`", "[link](http://a.b/c)", "_u_", "~~s~~", "text,"];
  let line = "";
  for (let i = 0; line.length < width; i++) line += `${parts[i % parts.length]} `;
  return line.slice(0, width).trim();
};

test("text viewer: highlighting files with long lines runs in small steps and keeps the page responsive", async ({
  page,
  baseURL,
}) => {
  const longestTask = await trackLongTasks(page);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Docs");
  // Knapp unter der Grenze für Zeilen ohne Farbe (1 000 Zeichen) und unter der für Dateien ohne Farbe (256 KB):
  // Beides lässt Shiki arbeiten, bei YAML wächst die Zeit je Zeile mit dem Quadrat der Länge.
  const yaml = Array.from({ length: 245 }, (_, i) => `key${i}: ${prose(990, i)}`).join("\n");
  // Über 128 KB gibt es Markdown nur als Quelltext, und der ist eingefärbt: Das geht gleich nach dem Öffnen los.
  const markdown = Array.from({ length: 245 }, () => dense(990)).join("\n\n");
  expect(yaml.length).toBeGreaterThan(240_000);
  expect(yaml.length).toBeLessThan(256 * 1024);
  expect(markdown.length).toBeGreaterThan(240_000);
  await data.createFile("docs", "Wide yaml", { path: "wide.yaml", data: text(yaml) });
  await data.createFile("docs", "Wide notes", { path: "wide.md", data: text(markdown) });

  await page.goto("/p/docs/a/wide-yaml");
  const yamlLines = contentOf(page, "wide.yaml").locator(".code-line");
  await expect(yamlLines).toHaveCount(245);
  // Das Einfärben läuft über viele Schritte und kommt bis zur letzten Zeile.
  await expect(yamlLines.last().locator(".code-token").first()).toBeVisible({ timeout: 20_000 });
  expect(await longestTask()).toBeLessThan(MAX_LONG_TASK_MS);

  await page.goto("/p/docs/a/wide-notes");
  await expect(page.getByText("Large Markdown files are shown as source.")).toBeVisible();
  const markdownLines = contentOf(page, "wide.md").locator(".code-line");
  await expect(markdownLines).toHaveCount(489);
  await expect(markdownLines.nth(488).locator(".code-token").first()).toBeVisible({
    timeout: 20_000,
  });
  expect(await longestTask()).toBeLessThan(MAX_LONG_TASK_MS);
});

test("text viewer: highlighter, grammars and Markdown load only when a file needs them, and never from elsewhere", async ({
  page,
  baseURL,
}) => {
  const requests = recordRequests(page);
  const scripts: Promise<string>[] = [];
  page.on("response", (response) => {
    if (response.request().resourceType() === "script") scripts.push(response.text());
  });
  /** In wie vielen der bisher geladenen Skripte steht `needle`? */
  const loaded = async (needle: string) =>
    (await Promise.all(scripts)).filter((script) => script.includes(needle)).length;
  const CORE = "createHighlighterCoreSync"; // Shiki
  const DARK_THEME = '"github-dark"';
  const GODOT = "source.gdresource";
  const YAML = "source.yaml";
  const MARKDOWN_CHUNK = "noopener noreferrer nofollow"; // react-markdown mit der Link-Behandlung des Viewers

  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Docs");
  await data.createImage("docs", "Hull");
  await data.createFile("docs", "Plain", { path: "plain.txt", data: text("just text") });
  await data.createFile("docs", "Level", {
    path: "level.tscn",
    data: text(SCENE, "application/octet-stream"),
  });
  await data.createFile("docs", "Notes", {
    path: "notes.md",
    data: text("# Notes", "text/markdown"),
  });
  const open = async (name: string) => {
    await page.getByRole("link", { name: "Docs", exact: true }).first().click();
    await page.getByRole("link", { name, exact: true }).click();
  };

  // Ein Bild: Weder Highlighter noch Markdown sind im Spiel.
  await page.goto("/p/docs/a/hull");
  await expect(page.getByRole("region", { name: "Image viewer" })).toBeVisible();
  for (const needle of [CORE, DARK_THEME, GODOT, MARKDOWN_CHUNK])
    expect(await loaded(needle)).toBe(0);

  // Klartext hat keine Grammatik: Auch dafür wird der Highlighter nicht geladen.
  await open("Plain");
  await expect(contentOf(page, "plain.txt").getByText("just text")).toBeVisible();
  for (const needle of [CORE, DARK_THEME, GODOT, MARKDOWN_CHUNK])
    expect(await loaded(needle)).toBe(0);

  // Eine Godot-Szene: Highlighter, beide Themes und die Godot-Grammatik, aber keine andere Sprache und kein Markdown.
  await open("Level");
  await expect(contentOf(page, "level.tscn").locator(".code-token").first()).toBeVisible();
  expect(await loaded(CORE)).toBe(1);
  expect(await loaded(DARK_THEME)).toBe(1);
  expect(await loaded(GODOT)).toBe(1);
  expect(await loaded(YAML)).toBe(0);
  expect(await loaded(MARKDOWN_CHUNK)).toBe(0);

  // Erst Markdown holt react-markdown.
  await open("Notes");
  await expect(viewerOf(page).getByRole("heading", { name: "Notes" })).toBeVisible();
  expect(await loaded(MARKDOWN_CHUNK)).toBe(1);

  // Nichts kommt von einem fremden Host, und es gibt kein WebAssembly (die Regex-Engine läuft in JavaScript).
  expect(requests.foreign(baseURL)).toEqual([]);
  expect(requests.urls.filter((url) => /\.wasm(\?|$)/.test(url))).toEqual([]);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("text viewer: long lines scroll inside the viewer, wrapping fits them, the toolbar fits the screen", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Data");
    const long = `{"prompt": "${"a very long prompt without any break, ".repeat(20)}"}`;
    await data.createFile("data", "Wide", {
      path: "wide.yaml",
      data: text(`key: ${"x".repeat(400)}\nother: 1\n`, "application/octet-stream"),
    });
    await data.createFile("data", "Prose", {
      path: "prose.txt",
      data: text(`${long}\nsecond line\n`),
    });

    // Quelltext bricht nicht um: Der Bereich scrollt, die Seite nicht.
    await page.goto("/p/data/a/wide");
    const content = contentOf(page, "wide.yaml");
    await expect(content.locator(".code-line").first()).toContainText("key:");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      375,
    );
    expect(await content.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    const wrap = page.getByRole("button", { name: "Wrap lines" });
    await expect(wrap).toHaveAttribute("aria-pressed", "false");
    await wrap.click();
    await expect(wrap).toHaveAttribute("aria-pressed", "true");
    expect(await content.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(false);

    // Gerendertes Markdown mit breiter Tabelle, langem Wort und Codeblock weitet die Seite ebenfalls nicht.
    await data.createFile("data", "Wide doc", {
      path: "wide.md",
      data: text(
        [
          "# Wide",
          `| ${Array.from({ length: 12 }, (_, i) => `column ${i}`).join(" | ")} |`,
          `| ${Array.from({ length: 12 }, () => "---").join(" | ")} |`,
          `| ${Array.from({ length: 12 }, (_, i) => `value number ${i}`).join(" | ")} |`,
          "",
          `https://example.com/${"a".repeat(300)}`,
          "",
          "```",
          "x".repeat(300),
          "```",
        ].join("\n"),
        "text/markdown",
      ),
    });
    await page.goto("/p/data/a/wide-doc");
    await expect(page.getByRole("heading", { name: "Wide", exact: true })).toBeVisible();
    await expect(page.getByRole("table")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      375,
    );

    // Fließtext bricht von Haus aus um.
    await page.goto("/p/data/a/prose");
    await expect(page.getByRole("button", { name: "Wrap lines" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(contentOf(page, "prose.txt").getByText("second line")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      375,
    );
    for (const name of ["Wrap lines", "Copy text"]) {
      const button = await page.getByRole("button", { name }).boundingBox();
      expect(button && button.x + button.width).toBeLessThanOrEqual(375);
    }
  });
});

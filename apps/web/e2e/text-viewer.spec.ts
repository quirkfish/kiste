import { once } from "node:events";
import { createWriteStream, mkdtempSync, openAsBlob, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { clipboardText } from "./helpers.ts";

const viewerOf = (page: Page) => page.getByRole("region", { name: "Text viewer" });
const contentOf = (page: Page, file: string) =>
  page.getByRole("region", { name: `Content of ${file}` });
const text = (content: string, type = "text/plain") => new Blob([content], { type });

/** All requests of the page, to check at the end that none leaves the own server (N-5). */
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

/** Messages a script from user Markdown would trigger: `alert` dialogs, errors on the console. */
function recordDialogs(page: Page) {
  const dialogs: string[] = [];
  page.on("dialog", async (dialog) => {
    dialogs.push(dialog.message());
    await dialog.dismiss();
  });
  return dialogs;
}

/**
 * How long the page could not do anything in one stretch: the longest long task (ms, tasks from 50 ms) since the page
 * loaded, including while it starts. Measuring begins before navigation, so call it before `page.goto`.
 * `reset()` starts a new measurement: tasks that began earlier no longer count (even if the browser reports them only
 * afterwards).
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
    // Tasks the browser has not reported yet belong to the measurement too.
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
 * The longest the page may stall in one stretch: clicks and input stay noticeably smooth.
 *
 * Long tasks measure wall-clock time, so they also depend on how fast the machine is and what else it is doing. Locally
 * the longest task while loading the large file takes about 100 ms, while highlighting under 100 ms; with the CPU
 * throttled to a sixth it is about 400 ms, which covers a slower machine. A slow CI runner is several times slower (the
 * toggle below: about 110 ms locally, over 500 ms there) and at times busy; the limit once broke there at 843 ms
 * without the viewer doing anything wrong. In CI the same limit as for the toggle (2 s) therefore applies: relative to
 * the runner's speed it is about as strict as 500 ms on a fast machine, and the bugs the test guards against cost many
 * times more (the whole file has about 48 times as many lines; highlighting the YAML file below in one go takes about
 * 1.5 s locally, and the page would stall that long).
 *
 * Measuring repeatedly and taking the shortest or median run would be the alternative, but measures something else
 * here: a second load is warm (the browser's code cache), locally with no task over 50 ms instead of about 100 ms on
 * the first.
 */
const MAX_LONG_TASK_MS = process.env.CI ? 2_000 : 500;

/**
 * Upper limit for a single, indivisible action on a large page: toggling line wrapping, one layout pass over about
 * 8,600 lines (the viewer does not re-highlight or re-render any line). That takes about 110 ms locally, but several
 * times as long on a slow CI runner (once over 500 ms) without the viewer doing anything wrong. The limit therefore
 * only catches a real freeze (seconds), e.g. if wrapping re-highlighted the whole text; whether loading itself stalls
 * the page is checked by `MAX_LONG_TASK_MS`.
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

  // Raw HTML appears as text, not as an element.
  await expect(viewer.getByText(`<script>window.__pwned = "script"`)).toBeVisible();
  await expect(viewer.getByText(`<img src="x" onerror=`)).toBeVisible();
  await expect(viewer.locator("script, img, iframe, object, embed, [onerror]")).toHaveCount(0);

  // A `javascript:` link is not a link; web addresses are links without referrer and with `noopener`.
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

  // The image does not load; it stays a link with the alt text.
  const pixel = viewer.getByRole("link", { name: "Tracking pixel" });
  await expect(pixel).toHaveAttribute("href", "https://tracker.example/pixel.png");
  await expect(pixel).toHaveAttribute("title", /not loaded/);

  // GFM: table and task list.
  await expect(viewer.getByRole("table")).toBeVisible();
  await expect(viewer.getByRole("cell", { name: "Hull" })).toBeVisible();
  await expect(viewer.locator("input[type=checkbox]")).toHaveCount(2);

  // Nothing runs after switching to the source (which appears as text) and back either.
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

  // A link to a heading scrolls there (the page scrolls in `main`), moves the focus and leaves the address alone.
  await viewer.getByRole("link", { name: "Jump to the end" }).click();
  await expect(end).toBeInViewport();
  await expect(end).toBeFocused();
  await expect(top).not.toBeInViewport();
  expect(page.url()).toBe(address);
  await viewer.getByRole("link", { name: "top" }).click();
  await expect(top).toBeInViewport();
  expect(page.url()).toBe(address);

  // Footnotes: reference there, back reference back.
  const reference = viewer.locator("a[data-footnote-ref]");
  const footnote = viewer.locator("li#user-content-fn-1");
  await reference.click();
  await expect(footnote).toBeInViewport();
  await expect(footnote).toContainText("The footnote text.");
  await expect(top).not.toBeInViewport();
  await viewer.getByRole("link", { name: "Back to reference 1" }).click();
  await expect(reference).toBeInViewport();
  expect(page.url()).toBe(address);
  // None of it left the page: the viewer is still there.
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
  // The server knows no MIME type of its own for `.tscn`; the extension decides.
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

  // The numbers are a CSS counter: selected and therefore copied text does not contain them.
  await expect(viewerOf(page).getByText("6 lines")).toBeVisible();
  expect(
    await content.locator("code").evaluate((code) => {
      getSelection()?.selectAllChildren(code);
      return getSelection()?.toString();
    }),
  ).toBe(SCENE.trimEnd());

  // Dark color scheme: the same tokens, another color, without re-highlighting.
  await page.getByRole("button", { name: "Toggle light/dark" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(keyword).toHaveCSS("color", "rgb(249, 117, 131)");

  // Strings get their color too (here the resource path), not only keywords.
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
  // Without a fitting MIME type the extension decides; `.markdown`, like `.md`, is text.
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
  // The number stays as written (`JSON.stringify(JSON.parse(…))` would turn it into 12345678901234567000).
  await expect(content.locator(".code-line").nth(2)).toContainText(`"seed": 12345678901234567890,`);
  await expect(content.locator(".code-line").nth(7)).toContainText(`"empty": {}`);

  await page.getByRole("button", { name: "Copy text" }).click();
  await expect(page.getByText("Copied", { exact: true })).toBeAttached();
  expect(await clipboardText(page)).toBe(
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

/** Writes a text file of at least `bytes` bytes made of 122-byte lines to `path`. */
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
  // Writing and uploading 50 MB takes much longer than a test's 30 s on a slow CI runner.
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
  // Not in `test-results`: every run empties it at the start, even while a second one is running.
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
  // 1 MB is just under 8,600 lines of 122 bytes; not the 410,000 of the whole file.
  expect(shown).toBeGreaterThan(8_000);
  expect(shown).toBeLessThan(9_000);
  expect(Date.now() - started).toBeLessThan(10_000);

  // Only the start went over the wire: one range request, 206, 1 MiB.
  expect(responses).toEqual([{ status: 206, range: "bytes=0-1048575", length: "1048576" }]);
  await expect(viewer.getByRole("link", { name: "Download" })).toHaveAttribute(
    "href",
    /\/versions\/1\/files\/huge\.txt$/,
  );

  // Loading and showing the start (the file is plain text, nothing is highlighted): the page never stalled for long.
  expect(await longestTask()).toBeLessThan(MAX_LONG_TASK_MS);

  // The page stays usable: toggling wrapping takes effect at once. It is a one-time layout pass over all lines and is
  // measured separately so that its duration on a slow runner does not count against loading.
  await longestTask.reset();
  const wrap = page.getByRole("button", { name: "Wrap lines" });
  const before = await wrap.getAttribute("aria-pressed");
  await wrap.click();
  await expect(wrap).not.toHaveAttribute("aria-pressed", before ?? "");
  expect(await longestTask()).toBeLessThan(MAX_TOGGLE_TASK_MS);
});

/** Prose without characters that mean something to YAML or Markdown, in lines of length `width`. */
const prose = (width: number, seed: number) => {
  const words = ["lorem", "ipsum", "dolor", "sit", "amet", "consectetur", "adipiscing", "elit"];
  let line = "";
  for (let i = seed; line.length < width; i++) line += `${words[i % words.length]} `;
  return line.slice(0, width).trim();
};
/** Markdown with dense markup: emphasis, code, links, strikethrough. */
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
  // Just under the limit for lines without highlighting (1,000 characters) and under the one for files without
  // highlighting (256 KB): both leave Shiki working, and for YAML the time per line grows with the square of its length.
  const yaml = Array.from({ length: 245 }, (_, i) => `key${i}: ${prose(990, i)}`).join("\n");
  // Above 128 KB Markdown is only shown as source, and that is highlighted: it starts right after opening.
  const markdown = Array.from({ length: 245 }, () => dense(990)).join("\n\n");
  expect(yaml.length).toBeGreaterThan(240_000);
  expect(yaml.length).toBeLessThan(256 * 1024);
  expect(markdown.length).toBeGreaterThan(240_000);
  await data.createFile("docs", "Wide yaml", { path: "wide.yaml", data: text(yaml) });
  await data.createFile("docs", "Wide notes", { path: "wide.md", data: text(markdown) });

  await page.goto("/p/docs/a/wide-yaml");
  const yamlLines = contentOf(page, "wide.yaml").locator(".code-line");
  await expect(yamlLines).toHaveCount(245);
  // Highlighting runs in many steps and reaches the last line.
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
  /** In how many of the scripts loaded so far does `needle` appear? */
  const loaded = async (needle: string) =>
    (await Promise.all(scripts)).filter((script) => script.includes(needle)).length;
  const CORE = "createHighlighterCoreSync"; // Shiki
  const DARK_THEME = '"github-dark"';
  const GODOT = "source.gdresource";
  const YAML = "source.yaml";
  const MARKDOWN_CHUNK = "noopener noreferrer nofollow"; // react-markdown with the viewer's link handling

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

  // An image: neither highlighter nor Markdown is involved.
  await page.goto("/p/docs/a/hull");
  await expect(page.getByRole("region", { name: "Image viewer" })).toBeVisible();
  for (const needle of [CORE, DARK_THEME, GODOT, MARKDOWN_CHUNK])
    expect(await loaded(needle)).toBe(0);

  // Plain text has no grammar: the highlighter is not loaded for it either.
  await open("Plain");
  await expect(contentOf(page, "plain.txt").getByText("just text")).toBeVisible();
  for (const needle of [CORE, DARK_THEME, GODOT, MARKDOWN_CHUNK])
    expect(await loaded(needle)).toBe(0);

  // A Godot scene: highlighter, both themes and the Godot grammar, but no other language and no Markdown.
  await open("Level");
  await expect(contentOf(page, "level.tscn").locator(".code-token").first()).toBeVisible();
  expect(await loaded(CORE)).toBe(1);
  expect(await loaded(DARK_THEME)).toBe(1);
  expect(await loaded(GODOT)).toBe(1);
  expect(await loaded(YAML)).toBe(0);
  expect(await loaded(MARKDOWN_CHUNK)).toBe(0);

  // Only Markdown fetches react-markdown.
  await open("Notes");
  await expect(viewerOf(page).getByRole("heading", { name: "Notes" })).toBeVisible();
  expect(await loaded(MARKDOWN_CHUNK)).toBe(1);

  // Nothing comes from a foreign host, and there is no WebAssembly (the regex engine runs in JavaScript).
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

    // Source does not wrap: the area scrolls, the page does not.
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

    // Rendered Markdown with a wide table, a long word and a code block does not widen the page either.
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

    // Prose wraps by default.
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

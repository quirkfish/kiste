import type { Locator, Page } from "@playwright/test";
import { seed, seedAsAgent, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import {
  box,
  decisionFlash,
  emulateSafeArea,
  expectPhoneFit,
  sidewaysFindings,
  smallTargets,
  touch,
} from "./helpers.ts";
import { png, type Rgba } from "./png.ts";

// Das Handy (F-110, ADR 0012): Sichten, Kommentieren und Freigeben mit dem Daumen, ohne Zoomen und ohne seitliches
// Scrollen. Jede Seite der Abläufe geht durch `expectPhoneFit`: Nichts ragt über den Rand (die Reihe der Karten im Finale
// ist die eine Ausnahme, `data-swipe`), und jedes Bedienelement ist mindestens 44 px groß. Die Maße kommen aus den Bounding
// Boxes. Die drei Hauptaktionen unten (Verwerfen, Kommentar, Freigeben) sind 56 px hoch.

/** 640 × 480 mit Verlauf: groß genug, dass ein Bild die Breite eines Handys füllt. */
const picture = (from: Rgba, to: Rgba) =>
  new Blob(
    [
      png(640, 480, (x, y) => {
        const t = (x / 640 + y / 480) / 2;
        return from.map((value, i) => Math.round(value + ((to[i] ?? 0) - value) * t)) as Rgba;
      }),
    ],
    { type: "image/png" },
  );
const RUST: Rgba = [190, 90, 40, 255];
const TEAL: Rgba = [30, 140, 150, 255];
const NAVY: Rgba = [20, 40, 110, 255];
const SAND: Rgba = [220, 200, 150, 255];

/** Ein Wischen, das Rasten der Reihe und das Scrollen der Seite dauern auf dem langsamen Runner Sekunden. */
const SCROLLED = { timeout: 20_000 };

/**
 * Wartet, bis die Reihe der Karten stillsteht (ausgerollt und eingerastet): Ihre Scrollposition ändert sich über drei
 * Messungen nicht. Wer sie berührt, solange sie noch rollt, hält sie nur an: Chromium unterdrückt den Tipp dazu, es gibt keinen
 * Klick, und die Reihe bleibt zwischen zwei Karten stehen. Auf dem Runner rollt sie länger; dort liefen die Pfeile damit ins
 * Leere (nachgestellt im Playwright-Image mit einer CPU).
 */
async function atRest(strip: Locator) {
  let last = Number.NaN;
  let still = 0;
  await expect
    .poll(
      async () => {
        const now = await strip.evaluate((element) => element.scrollLeft);
        still = now === last ? still + 1 : 0;
        last = now;
        return still;
      },
      { ...SCROLLED, intervals: [100] },
    )
    .toBeGreaterThanOrEqual(3);
}

/**
 * Führt `gesture` aus, bis die Anzeige `text` nennt. Jeder Versuch beginnt, wenn die Reihe stillsteht, und lässt die Geste aus,
 * wenn das Ziel schon erreicht ist; ein verschluckter Tipp oder Wisch wird so wiederholt, ohne einen zweiten dazuzugeben.
 */
async function until(
  strip: Locator,
  position: Locator,
  text: string,
  gesture: () => Promise<void>,
) {
  await expect(async () => {
    await atRest(strip);
    if ((await position.textContent()) !== text) await gesture();
    await expect(position).toHaveText(text, { timeout: 3_000 });
  }).toPass(SCROLLED);
  await atRest(strip);
}

/** Ein Agent legt zwei Assets in Prüfung und ein Kandidaten-Set an: Das ist der Eingang eines Morgens. */
async function seedMorning(page: Page, baseURL: string) {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Boys");
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const gate = await comfy.createFile("space-boys", "Hangar Gate", {
    path: "gate.png",
    data: picture(SAND, NAVY),
  });
  await comfy.setStatus(gate.id, 1, "review");
  const anchor = await comfy.createFile("space-boys", "Anchor", {
    path: "anchor.png",
    data: picture(RUST, SAND),
  });
  await comfy.client.uploadVersion(
    anchor.id,
    [{ path: "anchor-v2.png", data: picture(TEAL, NAVY) }],
    { note: "more blue", provenance: { prompt: "a rusty anchor, teal patina" } },
  );
  await comfy.setStatus(anchor.id, 2, "review");
  const { set } = await comfy.createCandidateSet("space-boys", "Wing, run 1", 5);
  // Drei Favoriten (#2 bis #4): Das Finale vergleicht sie.
  const { candidates } = await data.candidateSet(set.id);
  await data.markCandidates(
    set.id,
    candidates.slice(1, 4).map((candidate) => candidate.id),
    "favorite",
  );
  return { data, gate, anchor, set };
}

const entries = (page: Page) => page.getByRole("region", { name: "Entries" });
const row = (page: Page, name: RegExp) => entries(page).getByRole("link", { name });
const heading = (page: Page, name: string) => page.getByRole("heading", { name, level: 2 });
const decisions = (page: Page) => page.getByRole("group", { name: "Decision" });
const decide = (page: Page) => page.getByRole("button", { name: "Decide" });
const panel = (page: Page) => page.getByRole("complementary", { name: "Decision" });
const cardsOf = (page: Page) => page.locator("[data-swipe]").getByRole("article");

/**
 * Die Fußleiste und ihre drei Knöpfe messen: je 56 px hoch, gleich breit, bis an den unteren Rand der Seite (`inset`: so viel
 * bleibt dort für den Home-Balken frei).
 */
async function expectDecisionBar(page: Page, inset = 0) {
  const buttons = await decisions(page).getByRole("button").all();
  expect(buttons).toHaveLength(3);
  const boxes = await Promise.all(buttons.map((button) => box(button)));
  for (const rect of boxes) expect(Math.round(rect.height)).toBe(56);
  expect(new Set(boxes.map((rect) => Math.round(rect.width))).size).toBe(1);
  const viewport = page.viewportSize()?.height ?? 0;
  const bottom = Math.max(...boxes.map((rect) => rect.y + rect.height));
  expect(viewport - bottom).toBeGreaterThanOrEqual(inset);
  expect(viewport - bottom).toBeLessThanOrEqual(inset + 24);
  return boxes;
}

test.describe("phone, 390 × 844", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the viewport meta lets the page reach under the notch and the keyboard resize it; a double tap does not zoom", async ({
    page,
  }) => {
    await page.goto("/login");
    const meta = await page.locator('meta[name="viewport"]').getAttribute("content");
    expect(meta).toContain("width=device-width");
    // Kein Zoomverbot: Wer die Schrift vergrößern muss, darf es.
    expect(meta).not.toMatch(/maximum-scale|user-scalable/);
    expect(meta).toContain("viewport-fit=cover");
    expect(meta).toContain("interactive-widget=resizes-content");
    // Ein Doppeltipp zoomt nicht (Pfeile und Knöpfe werden schnell hintereinander getippt); Zwei-Finger-Zoom bleibt erlaubt.
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).touchAction)).toBe(
      "manipulation",
    );
  });

  test("inbox: from the list to approve, with a thumb: two steps, three actions of 56 px, a sheet for the comment", async ({
    page,
    baseURL,
  }) => {
    test.slow();
    const { data, gate } = await seedMorning(page, baseURL);

    // Schritt 1, die Liste: eine Spalte, jede Zeile ein Ziel von 44 px, die Reiter und Filter auch.
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
    await expect(entries(page).getByRole("link")).toHaveCount(3);
    await expectPhoneFit(page, "inbox list");
    await expect(heading(page, "Anchor")).toBeHidden();

    // Schritt 2, das Detail: „Zurück“ mit „n von m“ und Pfeilen, Titel mit Marken, der Umschalter der Versionen, das Bild.
    await row(page, /^Anchor/).tap();
    await expect(heading(page, "Anchor")).toBeVisible();
    await expect(page.getByRole("button", { name: "Back to the inbox" })).toBeVisible();
    await expect(page.getByText("2 of 3", { exact: true })).toBeVisible();
    const versions = page.getByRole("group", { name: "View" });
    await expect(versions.getByRole("button")).toHaveText(["Version 1", "Version 2", "Compare"]);
    // Am Handy beginnt es mit der neuen Version; das Bild füllt die Breite der Seite ohne Rahmen darum.
    await expect(versions.getByRole("button", { name: "Version 2" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const compare = page.getByRole("region", { name: "Compare versions" });
    await expect(compare.getByRole("img", { name: "Anchor (version 2)", exact: true })).toBeVisible(
      { timeout: 15_000 },
    );
    const stage = await box(compare.getByRole("application"));
    expect(stage.x).toBeGreaterThanOrEqual(15);
    expect(stage.x + stage.width).toBeLessThanOrEqual(375);
    expect(stage.width).toBeGreaterThan(340);
    // Die Bühne hat die Form des Bildes (4:3), statt in einem doppelt so hohen Rahmen zu stehen.
    expect(stage.height).toBeLessThan(stage.width);
    await expectPhoneFit(page, "inbox detail");

    // Die Fußleiste: Verwerfen | Kommentar | Freigeben, 56 px; sie bleibt, wenn die Seite scrollt.
    const before = await expectDecisionBar(page);
    await page.getByText("What ComfyUI changed").scrollIntoViewIfNeeded();
    const after = await expectDecisionBar(page);
    expect(after[0]?.y).toBe(before[0]?.y);
    await expect(decisions(page).getByRole("button")).toHaveText([
      /^Reject/,
      /^Comment/,
      /^Approve/,
    ]);

    // Version 1 und der Vergleich sind je ein Tipp: Die Leiste gilt weiter der neuen Version.
    await versions.getByRole("button", { name: "Version 1" }).tap();
    await expect(compare.getByRole("img", { name: "Anchor (version 1)", exact: true })).toBeVisible(
      { timeout: 15_000 },
    );
    await versions.getByRole("button", { name: "Compare" }).tap();
    await expect(compare.getByRole("slider")).toBeVisible();
    await expectPhoneFit(page, "inbox detail, compare");
    await expect(page.getByText("Decision for version 2")).toBeVisible();

    // Verwerfen fragt nach dem Grund, in einem Dialog, der in die Breite passt; Abbrechen lässt alles, wie es war.
    await decisions(page).getByRole("button", { name: "Reject" }).tap();
    const reject = page.getByRole("dialog");
    await expect(reject).toBeVisible();
    await expectPhoneFit(page, "reject dialog");
    await reject.getByRole("button", { name: "Cancel" }).tap();
    await expect(reject).toBeHidden();

    // Kommentieren: ein Blatt von unten über die ganze Breite, das Feld hat den Fokus, nichts läuft über.
    await decisions(page).getByRole("button", { name: "Comment" }).tap();
    const sheet = page.getByRole("group", { name: "New comment" });
    await expect(sheet).toBeVisible();
    const editor = sheet.getByRole("combobox", { name: "New comment" });
    await expect(editor).toBeFocused();
    const sheetBox = await box(sheet);
    expect(sheetBox.x).toBeLessThan(1);
    expect(Math.round(sheetBox.width)).toBe(390);
    expect(Math.round(sheetBox.y + sheetBox.height)).toBe(844);
    await expectPhoneFit(page, "inbox comment sheet");
    await editor.fill("Mehr Blau im Rost, bitte.");
    await sheet.getByRole("button", { name: "Comment", exact: true }).tap();
    await expect(sheet).toBeHidden();
    // Der Ball liegt beim Agenten: Der Eintrag geht, die Ansicht steht beim nächsten.
    await expect(heading(page, "Hangar Gate")).toBeVisible();
    await expectPhoneFit(page, "inbox detail after the comment");

    // Freigeben: ein Tipp auf den dritten Knopf; das Asset ist freigegeben, der Eintrag weg, die Ansicht steht beim Set.
    await decisions(page).getByRole("button", { name: "Approve" }).tap();
    await expect(heading(page, "Wing, run 1")).toBeVisible();
    const hits = await data.search({ q: "Hangar" });
    expect(hits.map((hit) => [hit.id, hit.status])).toEqual([[gate.id, "approved"]]);
    await expectPhoneFit(page, "inbox, a set");
    await page.getByRole("link", { name: "Open contact sheet" }).tap();
    await expect(page).toHaveURL(/\/p\/space-boys\/sets\/wing-run-1$/);
  });

  test("inbox: a finger on the arrows and on “Back” moves between the entries and the list", async ({
    page,
    baseURL,
  }) => {
    test.slow();
    await seedMorning(page, baseURL);
    await page.goto("/");
    await row(page, /^Hangar Gate/).tap();
    await expect(heading(page, "Hangar Gate")).toBeVisible();
    await expect(page.getByText("3 of 3", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Previous entry" }).tap();
    await expect(heading(page, "Anchor")).toBeVisible();
    await expect(page.getByText("2 of 3", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Back to the inbox" }).tap();
    await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
    await expect(heading(page, "Anchor")).toBeHidden();
  });

  test("inbox: text, JSON and files with very long lines fit the screen: they scroll inside their box, not the page", async ({
    page,
    baseURL,
  }) => {
    test.slow();
    await setupAdmin(page);
    await seed(baseURL).createProject("Ships");
    const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
    const long = "a-very-long-unbreakable-token-that-has-no-spaces-and-keeps-going-".repeat(4);
    const files = [
      [
        "Notes",
        "notes.md",
        "text/markdown",
        `# Heading\n\n${long}\n\n\`\`\`\nconst line = "${long}";\n\`\`\`\n`,
      ],
      [
        "Config",
        "config.json",
        "application/json",
        JSON.stringify({ key: long, nested: { a: 1 } }),
      ],
      ["Engine", `${long}.wav`, "audio/wav", "RIFF x"],
    ] as const;
    for (const [name, path, type, content] of files) {
      const asset = await comfy.createFile("ships", name, {
        path,
        data: new Blob([content], { type }),
      });
      await comfy.setStatus(asset.id, 1, "review");
    }

    await page.goto("/");
    await expect(entries(page).getByRole("link")).toHaveCount(3);
    for (const [name] of files) {
      await row(page, new RegExp(`^${name}`)).tap();
      await expect(heading(page, name)).toBeVisible();
      // Der Text lädt nach (Datei und Darstellung): Gemessen wird, wenn die lange Zeile da ist.
      await expect(page.getByText("a-very-long-unbreakable").first()).toBeVisible();
      await expectPhoneFit(page, `inbox detail, ${name}`);
      await page.getByRole("button", { name: "Back to the inbox" }).tap();
    }
  });

  test("inbox: waiting for agents shows your feedback first, with a follow-up of 44 px", async ({
    page,
    baseURL,
  }) => {
    test.slow();
    const { anchor } = await seedMorning(page, baseURL);
    // Dein Kommentar an der Version in Prüfung legt den Ball zum Agenten: Der Eintrag steht unter „Waiting for agents“.
    const token = await page.request.post("/api/v1/tokens", {
      headers: { Origin: new URL(baseURL).origin },
      data: { name: "e2e", scopes: ["read", "write", "comment"] },
    });
    expect(token.status()).toBe(201);
    const me = seed(baseURL, ((await token.json()) as { token: string }).token);
    await me.createComment(anchor.id, "Rost zu orange, bitte mehr Blau.", { version: 2 });

    await page.goto("/?side=agents");
    await expect(row(page, /^Anchor/)).toBeVisible();
    await expectPhoneFit(page, "waiting for agents, list");
    await row(page, /^Anchor/).tap();
    await expect(heading(page, "Anchor")).toBeVisible();
    // Die Karte mit deinem Feedback steht vor dem Bild; ihr Knopf zum Nachfassen ist ein Ziel von 44 px.
    const feedback = page.getByRole("region", { name: /^Your feedback/ });
    await expect(feedback.getByText("Rost zu orange, bitte mehr Blau.")).toBeVisible();
    const followUp = feedback.getByRole("button", { name: "Follow up" });
    expect((await box(followUp)).height).toBeGreaterThanOrEqual(44);
    const [card, stage] = [
      await box(feedback),
      await box(page.getByRole("region", { name: "Compare versions" })),
    ];
    expect(card.y).toBeLessThan(stage.y);
    await expectPhoneFit(page, "waiting for agents, detail");
    await followUp.tap();
    await expect(page.getByRole("group", { name: "New comment" })).toBeVisible();
    await expectPhoneFit(page, "waiting for agents, follow-up sheet");
  });

  test("points: switch the tool on, tap the image, a sheet from below takes the text, the marker has a 44 px tap area", async ({
    page,
    baseURL,
  }) => {
    test.slow();
    const { data, anchor } = await seedMorning(page, baseURL);
    await page.goto("/p/space-boys/a/anchor");
    const image = page.getByRole("img", { name: "Anchor", exact: true });
    await expect(image).toHaveJSProperty("naturalWidth", 640, { timeout: 15_000 });
    const stage = page.getByRole("application", { name: "Image view: Anchor" });
    await expectPhoneFit(page, "asset page");

    // Das Werkzeug zuerst: Ein Tipp ohne es setzt nichts. Der Hinweis sagt, was zu tun ist.
    await stage.scrollIntoViewIfNeeded();
    const rect = await box(stage);
    await page.touchscreen.tap(rect.x + rect.width * 0.5, rect.y + rect.height * 0.5);
    const sheet = page.getByRole("group", { name: "New comment" });
    await expect(sheet).toBeHidden();
    const tool = page.getByRole("button", { name: "Place a point" });
    await tool.tap();
    await expect(tool).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText(/Click or tap the image to place a point/)).toBeVisible();

    // Ein Tipp in die untere Hälfte der Bühne: Das Blatt deckt den unteren Rand, der Punkt bleibt darüber zu sehen.
    await stage.scrollIntoViewIfNeeded();
    const at = await box(stage);
    await page.touchscreen.tap(at.x + at.width * 0.4, at.y + at.height * 0.85);
    await expect(sheet).toBeVisible();
    const editor = sheet.getByRole("combobox", { name: "New comment" });
    await expect(editor).toBeFocused();
    const sheetBox = await box(sheet);
    expect(Math.round(sheetBox.y + sheetBox.height)).toBe(844);
    const draft = stage.getByRole("img", { name: /^New Point 1/ });
    await expect
      .poll(async () => {
        const dot = await draft.boundingBox();
        return dot ? sheetBox.y - (dot.y + dot.height) : -1;
      }, SCROLLED)
      .toBeGreaterThan(0);
    await expectPhoneFit(page, "pin editor sheet");

    await editor.fill("Rost zu orange");
    await sheet.getByRole("button", { name: "Comment", exact: true }).tap();
    await expect(sheet).toBeHidden();
    const comments = await data.comments(anchor.id);
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({ body: "Rost zu orange", anchor: { kind: "point" } });

    // Der Marker misst 44 px zum Tippen, auch wenn der Punkt kleiner ist: Alle vier Ecken des Quadrats treffen ihn.
    const marker = stage.getByRole("button", { name: /^Point 1: Rost zu orange/ });
    await expect(marker).toBeVisible();
    const dot = await box(marker);
    const centre = { x: dot.x + dot.width / 2, y: dot.y + dot.height / 2 };
    const hits = await page.evaluate(
      ({ x, y }) =>
        [-21, 21].flatMap((dx) =>
          [-21, 21].map(
            (dy) => !!document.elementFromPoint(x + dx, y + dy)?.closest("button[aria-pressed]"),
          ),
        ),
      centre,
    );
    expect(hits).toEqual([true, true, true, true]);
    await marker.tap();
    await expect(marker).toHaveAttribute("aria-pressed", "true");
    await expectPhoneFit(page, "asset page with a marker");
  });

  test("points: a point of an earlier version is a ghost; its card stays inside the image and its link has 44 px", async ({
    page,
    baseURL,
  }) => {
    test.slow();
    const { data, anchor } = await seedMorning(page, baseURL);
    // Ein offener Punkt an Version 1, nah am rechten Rand: Auf Version 2 steht er als Geist, die Karte würde überstehen.
    await data.createComment(anchor.id, "Rost zu orange", {
      version: 1,
      anchor: { kind: "point", x: 0.92, y: 0.4 },
    });
    await page.goto("/p/space-boys/a/anchor");
    const stage = page.getByRole("application", { name: "Image view: Anchor" });
    const ghost = stage.getByRole("button", { name: "Point 1 from v1: Rost zu orange" });
    await expect(ghost).toBeVisible({ timeout: 15_000 });
    await ghost.tap();
    const card = stage.getByText("From version 1, read only.").locator("xpath=..");
    await expect(card).toBeVisible();
    const [frame, shown] = [await box(stage), await box(card)];
    expect(shown.x).toBeGreaterThanOrEqual(frame.x);
    expect(shown.x + shown.width).toBeLessThanOrEqual(frame.x + frame.width);
    await expectPhoneFit(page, "asset page with a ghost point");
  });

  test("contact sheet: a candidate opens in its own view and is marked with a thumb; the selection shows in the bar", async ({
    page,
    baseURL,
  }) => {
    test.slow();
    const { data, set } = await seedMorning(page, baseURL);
    await page.goto("/p/space-boys/sets/wing-run-1");
    const grid = page.getByRole("list", { name: "Candidates" });
    await expect(grid.getByRole("listitem")).toHaveCount(5);

    // Ein Tipp auf die Kachel öffnet den Kandidaten; Favorit und Verwerfen sind Knöpfe von 44 px.
    await grid.getByRole("link", { name: /^Candidate 1/ }).tap();
    await expect(page.getByRole("heading", { name: "Candidate 1 of 5" })).toBeVisible();
    await expectPhoneFit(page, "candidate view");
    await page.getByRole("button", { name: /^Favorite/ }).tap();
    await expect
      .poll(async () => (await data.candidateSet(set.id)).candidates[0]?.mark, SCROLLED)
      .toBe("favorite");
    await page.getByRole("link", { name: "Next candidate" }).tap();
    await expect(page.getByRole("heading", { name: "Candidate 2 of 5" })).toBeVisible();
    await page.getByRole("button", { name: "Back to overview" }).tap();

    // Zum Übernehmen wählt man Kacheln mit dem Kästchen; die Leiste unten zählt, ihr Kreuz nimmt die Wahl zurück.
    await grid.getByRole("checkbox", { name: "Select candidate 3" }).check();
    const bar = page.getByRole("region", { name: "Decision" });
    await expect(bar.getByText("1 selected · #3")).toBeVisible();
    await expectPhoneFit(page, "contact sheet with a selection");
    await bar.getByRole("button", { name: "Clear selection" }).tap();
    await expect(bar.getByText(/selected/)).toBeHidden();
  });

  test("finale: cards in a row you can swipe, “Best” as a switch, the decision as a sheet from below with the four ways", async ({
    page,
    baseURL,
  }) => {
    test.slow();
    const { data, set } = await seedMorning(page, baseURL);

    // Vom Kontaktabzug zum Finale: Die Leiste unten hat Ziele von 44 px.
    await page.goto("/p/space-boys/sets/wing-run-1");
    await expect(page.getByRole("list", { name: "Candidates" }).getByRole("listitem")).toHaveCount(
      5,
    );
    await expectPhoneFit(page, "contact sheet");
    await page.getByRole("link", { name: /Compare favorites/ }).tap();
    await expect(page.getByRole("heading", { name: "Finale", level: 1 })).toBeVisible();

    // Eine Reihe von Karten mit Anzeige „#2 · 1 of 3“: Die erste füllt fast die Breite, die zweite schaut heraus.
    const position = page.getByText(/^#\d+ · \d of 3$/);
    await expect(position).toHaveText("#2 · 1 of 3", SCROLLED);
    const cards = cardsOf(page);
    await expect(cards).toHaveCount(3);
    const [first, second] = [await box(cards.nth(0)), await box(cards.nth(1))];
    expect(first.width).toBeGreaterThan(300);
    expect(first.x).toBeGreaterThanOrEqual(15);
    expect(second.x).toBeLessThan(390);
    // Die Reihe ist die einzige Stelle, die seitlich scrollt: Die Seite selbst tut es nicht.
    await expectPhoneFit(page, "finale");

    // Wischen, mit dem Finger auf dem Kopf der Karte (auf einer Bühne gehört der Finger dem Zoomen): die zweite Karte.
    const strip = page.locator("[data-swipe]");
    const head = await box(cards.nth(0).getByRole("heading", { name: "#2" }));
    const y = head.y + head.height / 2;
    await until(strip, position, "#3 · 2 of 3", () =>
      touch(page, [{ from: { x: 300, y }, to: { x: 60, y } }]),
    );
    // Die Pfeile tun dasselbe, mit einem Tipp.
    const next = page.getByRole("button", { name: "Next candidate" });
    await until(strip, position, "#4 · 3 of 3", () => next.tap());
    await expect(next).toHaveAttribute("aria-disabled", "true");
    await until(strip, position, "#3 · 2 of 3", () =>
      page.getByRole("button", { name: "Previous candidate" }).tap(),
    );

    // „Bester“ ist ein Schalter über die ganze Zeile (48 px).
    const best = cards.nth(1).getByRole("radio", { name: "Best" });
    const label = best.locator("xpath=ancestor::label");
    expect((await box(label)).height).toBeGreaterThanOrEqual(48);
    await label.tap();
    await expect(best).toBeChecked();

    // Die Entscheidung: Der Knopf unten (56 px) öffnet ein Blatt mit den vier Wegen.
    expect(Math.round((await box(decide(page))).height)).toBe(56);
    await expect(panel(page)).toBeHidden();
    await decide(page).tap();
    await expect(panel(page)).toBeVisible();
    const sheet = await box(panel(page));
    expect(Math.round(sheet.width)).toBe(390);
    expect(Math.round(sheet.y + sheet.height)).toBe(844);
    await expect(panel(page).getByRole("radio")).toHaveCount(4);
    await expectPhoneFit(page, "finale decision sheet");

    // Übernehmen: Der Name steht im Feld, der Knopf (56 px) nennt den Besten und führt zum neuen Asset.
    await panel(page)
      .getByRole("radio", { name: /^Promote/ })
      .first()
      .tap();
    const submit = panel(page).getByRole("button", { name: "Promote #3" });
    expect(Math.round((await box(submit)).height)).toBe(56);
    await expectPhoneFit(page, "finale decision sheet, promote");
    await submit.tap();
    await expect(decisionFlash(page).getByRole("link", { name: "Open asset" })).toHaveAttribute(
      "href",
      "/p/space-boys/a/wing",
    );
    await expectPhoneFit(page, "the notice after promoting");
    const promoted = (await data.candidateSet(set.id)).candidates.find((c) => c.promoted);
    expect(promoted?.number).toBe(3);
  });

  test("finale with 3D models: the cards, the controls of the shared camera and the light fit the screen, every target is 44 px", async ({
    page,
    baseURL,
  }) => {
    // Echtes WebGL (auf dem Runner in Software): wie die anderen 3D-Tests mit viel Zeit, gemessen wird nur das Gerüst.
    test.setTimeout(180_000);
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Ships");
    const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
    const { set } = await comfy.createModelCandidateSet("ships", "Hull run", 4);
    const { candidates } = await data.candidateSet(set.id);
    await data.markCandidates(
      set.id,
      candidates.slice(0, 3).map((candidate) => candidate.id),
      "favorite",
    );
    await page.goto("/p/ships/sets/hull-run/finale?c=1,2,3");
    await expect(cardsOf(page)).toHaveCount(3);
    await expect(page.getByRole("button", { name: "Reset camera" })).toBeVisible();
    await expectPhoneFit(page, "finale with 3D models");
  });

  test("finale: the sheet closes with its button and with Esc, and keeps what was typed", async ({
    page,
    baseURL,
  }) => {
    test.slow();
    await seedMorning(page, baseURL);
    await page.goto("/p/space-boys/sets/wing-run-1/finale?c=2,3,4");
    await expect(cardsOf(page)).toHaveCount(3);
    await decide(page).tap();
    await panel(page)
      .getByRole("radio", { name: /^None fits/ })
      .tap();
    const note = panel(page).getByRole("textbox", { name: /^Note for ComfyUI/ });
    await note.fill("Alle zu dunkel");
    await panel(page).getByRole("button", { name: "Close", exact: true }).tap();
    await expect(panel(page)).toBeHidden();
    await decide(page).tap();
    await expect(note).toHaveValue("Alle zu dunkel");
    // Esc schließt das Blatt; erst ein zweites Esc führt zurück zum Kontaktabzug.
    await page.keyboard.press("Escape");
    await expect(panel(page)).toBeHidden();
    await expect(page).toHaveURL(/\/finale/);
  });

  test("library: a list, the preview as a sheet from below, the selection as a bar at the bottom", async ({
    page,
    baseURL,
  }) => {
    test.slow();
    await seedMorning(page, baseURL);
    await page.goto("/bibliothek");
    await expect(page.locator("main [data-hit-name]")).toHaveCount(3);
    await expectPhoneFit(page, "library");
    // Die Filter liegen hinter einem Knopf; aufgeklappt sind auch sie Ziele von 44 px.
    await page.getByRole("button", { name: "Filters" }).tap();
    await expect(page.getByLabel("Sort by")).toBeVisible();
    await expectPhoneFit(page, "library filters");
    await page.getByRole("button", { name: "Filters" }).tap();

    // Suche nach Bedarf: Treffer mit Fundstellen, der Brief „Nichts Passendes dabei?“ und das Raster statt der Liste.
    await page.goto("/bibliothek?q=anchor+rusty");
    await expect(page.locator("main [data-hit-name]")).toHaveCount(1);
    await expect(page.getByText("Nothing suitable?")).toBeVisible();
    await expectPhoneFit(page, "library search");
    await page.goto("/bibliothek?view=grid");
    await expect(page.locator("main [data-hit-name]")).toHaveCount(3);
    await expectPhoneFit(page, "library grid");
    await page.goto("/bibliothek");
    await expect(page.locator("main [data-hit-name]")).toHaveCount(3);

    // Auswahl: Ein Tipp auf das Kästchen (44 px) ruft die Fußleiste, sie reicht über die ganze Breite.
    await page.getByRole("checkbox", { name: "Select Anchor" }).check();
    const bar = page.getByRole("region", { name: "Selection" });
    await expect(bar.getByText("1 selected")).toBeVisible();
    const barBox = await box(bar);
    expect(barBox.x).toBeLessThan(1);
    expect(Math.round(barBox.width)).toBe(390);
    expect(Math.round(barBox.y + barBox.height)).toBe(844);
    await expectPhoneFit(page, "library selection");
    await bar.getByRole("button", { name: "Clear selection" }).tap();
    await expect(bar).toBeHidden();

    // Vorschau: ein Blatt von unten, mit Schaltflächen von 44 px.
    await page.getByRole("button", { name: "Preview of Anchor" }).tap();
    const preview = page.getByRole("complementary", { name: "Preview" });
    await expect(preview.getByRole("heading", { name: "Anchor" })).toBeVisible();
    const sheet = await box(preview);
    expect(Math.round(sheet.y + sheet.height)).toBe(844);
    await expectPhoneFit(page, "library preview");
    await preview.getByRole("button", { name: "Close preview" }).tap();
    await expect(preview).toBeHidden();
  });

  test("safe areas: with a notch and a home bar the bars keep clear of them", async ({
    page,
    baseURL,
  }) => {
    test.slow();
    await seedMorning(page, baseURL);
    await emulateSafeArea(page, { top: 47, bottom: 34 });
    await page.goto("/");
    await row(page, /^Anchor/).tap();
    await expect(heading(page, "Anchor")).toBeVisible();
    // Unter den Knöpfen der Fußleiste bleibt mindestens der Home-Balken frei, und nichts ragt über den Rand.
    await expectDecisionBar(page, 34);
    const menu = await box(page.getByRole("button", { name: "Menu", exact: true }));
    expect(menu.y).toBeGreaterThanOrEqual(47);
    expect(await sidewaysFindings(page)).toEqual([]);
  });

  test("the guard: a block wider than the screen and a button that is too small are found", async ({
    page,
    baseURL,
  }) => {
    await seedMorning(page, baseURL);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
    await expect(entries(page).getByRole("link")).toHaveCount(3);
    expect(await sidewaysFindings(page)).toEqual([]);
    expect(await smallTargets(page)).toEqual([]);

    // Ein 600 px breiter Block in der Liste und ein Knopf von 30 px: Beides muss auffallen.
    await page.evaluate(() => {
      const list = document.querySelector('[aria-label="Entries"]');
      const wide = document.createElement("div");
      wide.textContent = "zu breit";
      wide.style.cssText = "width: 600px; height: 20px";
      const small = document.createElement("button");
      small.textContent = "klein";
      small.style.cssText = "width: 30px; height: 30px";
      list?.append(wide, small);
    });
    expect((await sidewaysFindings(page)).join("\n")).toMatch(/zu breit/);
    expect((await smallTargets(page)).join("\n")).toMatch(/klein": 30 x 30/);
  });
});

/**
 * Die Größen, auf denen Handys stehen: schmal (360), breit (430) und quer gehalten (844 × 390 und 740 × 360); 390 × 844
 * ist die Mitte und läuft oben. Quer gilt die Fassung für das Handy weiter (unter 1024 px): die Schublade statt der
 * Seitenleiste, die Fußleiste unten, mit Rändern für die Kerben links und rechts.
 */
const SIZES = [
  { width: 360, height: 740 },
  { width: 430, height: 932 },
  { width: 844, height: 390 },
  { width: 740, height: 360 },
];

for (const size of SIZES) {
  const where = `${size.width} × ${size.height}`;
  test.describe(`phone, ${where}`, () => {
    test.use({ viewport: size, hasTouch: true, isMobile: true });

    test("inbox, library and finale: nothing sticks out, every target is 44 px, the actions are reachable", async ({
      page,
      baseURL,
    }) => {
      test.slow();
      await seedMorning(page, baseURL);
      const landscape = size.width > size.height;
      // Quer hat ein Handy Kerben an den Seiten und einen schmalen Streifen unten.
      const side = landscape ? 47 : 0;
      if (landscape) await emulateSafeArea(page, { left: side, right: side, bottom: 21 });

      await page.goto("/");
      await expect(entries(page).getByRole("link")).toHaveCount(3);
      await expectPhoneFit(page, `inbox list, ${where}`);
      await row(page, /^Anchor/).tap();
      await expect(heading(page, "Anchor")).toBeVisible();
      await expect(
        page.getByRole("region", { name: "Compare versions" }).getByRole("application"),
      ).toBeVisible();
      await expectPhoneFit(page, `inbox detail, ${where}`);
      // Die drei Knöpfe sind erreichbar: 56 px hoch, im Bild, auch wenn der Bildschirm niedrig ist.
      const buttons = await Promise.all(
        (await decisions(page).getByRole("button").all()).map((button) => box(button)),
      );
      expect(buttons).toHaveLength(3);
      for (const rect of buttons) {
        expect(Math.round(rect.height)).toBe(56);
        expect(rect.x).toBeGreaterThanOrEqual(side);
        expect(rect.x + rect.width).toBeLessThanOrEqual(size.width - side);
        expect(rect.y + rect.height).toBeLessThanOrEqual(size.height);
      }

      await page.goto("/bibliothek");
      await expect(page.locator("main [data-hit-name]")).toHaveCount(3);
      await expectPhoneFit(page, `library, ${where}`);

      await page.goto("/p/space-boys/sets/wing-run-1/finale?c=2,3,4");
      await expect(cardsOf(page)).toHaveCount(3);
      await expectPhoneFit(page, `finale, ${where}`);
      await decide(page).tap();
      await expect(panel(page)).toBeVisible();
      await expectPhoneFit(page, `finale decision sheet, ${where}`);
      // Das Blatt ist nie höher als der Bildschirm, auch quer: Es scrollt in sich.
      expect((await box(panel(page))).y).toBeGreaterThanOrEqual(0);
    });
  });
}

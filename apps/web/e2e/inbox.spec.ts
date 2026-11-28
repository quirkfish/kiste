import { unwrap } from "@kiste/api";
import type { Locator, Page } from "@playwright/test";
import { reportFix, seed, seedAsAgent, seedAsHuman, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { heldNotice, hitRow, mainNav } from "./helpers.ts";
import { png, type Rgba } from "./png.ts";

const RED: Rgba = [200, 30, 30, 255];
const BLUE: Rgba = [30, 60, 200, 255];
const image = (color: Rgba) => new Blob([png(64, 48, () => color)], { type: "image/png" });

const entries = (page: Page) => page.getByRole("region", { name: "Entries" });
const row = (page: Page, name: RegExp) => entries(page).getByRole("link", { name });
const heading = (page: Page, name: string) => page.getByRole("heading", { name, level: 2 });
const decisions = (page: Page) => page.getByRole("group", { name: "Decision" });
const tab = (page: Page, name: string) => page.getByRole("tab", { name });
/** Karte eines Sets im Reiter „Candidate sets“ der Projektseite. */
const setCard = (page: Page, name: string) =>
  page
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name, level: 2, exact: true }) });
/** Die Zähler stehen in der Seitenleiste und im Reiter; beide kommen aus `GET /inbox/counts`. */
const counts = (page: Page, waitingForYou: number) => [
  tab(page, `Waiting for you ${waitingForYou}`),
  mainNav(page).getByRole("link", { name: `Inbox ${waitingForYou}` }),
];
/** Länger als die 5 s, die eine Aktion an einem Set zurückgehalten wird, auch auf dem langsamen Runner. */
const SENT = { timeout: 20_000 };
const noOverflow = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main");
    return !!main && main.scrollWidth <= main.clientWidth;
  });

/** Ein Bild in beiden Versionen der Ansicht „Vorher und Nachher“ (der Viewer wartet auf das Thumbnail). */
async function expectBeforeAndAfter(page: Page, name: string) {
  const compare = page.getByRole("region", { name: "Compare versions" });
  for (const number of [1, 2]) {
    await expect(
      compare
        .getByRole("region", { name: `Version ${number}`, exact: true })
        .getByRole("img", { name: `${name} (version ${number})`, exact: true }),
    ).toBeVisible({ timeout: 15_000 });
  }
}

/**
 * Der Weg aus dem Ticket: Ein Agent meldet dein Feedback als erledigt, beim Anker in einer neuen Version, beim Tor in
 * dessen erster. Der Eingang zeigt den Eintrag mit seinem Grund, Vorher und Nachher und was sich geändert hat; `J` und
 * `K` wechseln, `F` gibt frei, der Eintrag verschwindet, der nächste ist gewählt. Alles per Tastatur; Zähler, Wechsel und
 * Entscheidung werden angesagt. Eine Version, die nur in Prüfung ist, wartet auf niemanden: Sie steht im Projekt mit dem
 * Filter „Status: In Prüfung“ (ADR 0021).
 */
test("inbox: a reported fix shows up with its reason; F approves it and the next entry is chosen; a version in review is only in the project", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Boys");
  const rainer = await seedAsHuman(page, baseURL);
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  // Nur in Prüfung: Das steht in keinem Eingang.
  const hull = await comfy.createFile("space-boys", "Hull", {
    path: "hull.png",
    data: image(BLUE),
  });
  await comfy.setStatus(hull.id, 1, "review");
  // Die jüngste Änderung steht oben: erst das Tor, dann der Anker.
  const gate = await comfy.createFile("space-boys", "Hangar Gate", {
    path: "gate.png",
    data: image(RED),
  });
  await reportFix(rainer, comfy, gate.id, 1);
  const anchor = await comfy.createFile("space-boys", "Anchor", {
    path: "anchor.png",
    data: image(RED),
  });
  await comfy.client.uploadVersion(anchor.id, [{ path: "anchor-v2.png", data: image(BLUE) }], {
    note: "more blue",
    provenance: { prompt: "a rusty anchor, teal patina" },
  });
  await reportFix(rainer, comfy, anchor.id, 2, { on: 1 });

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
  // Beide Einträge warten auf dich, die Version in Prüfung nicht; die Zähler stimmen mit der API überein.
  for (const counter of counts(page, 2)) await expect(counter).toBeVisible();
  await expect(row(page, /^Hull/)).toHaveCount(0);

  // Der Anker (jüngste Änderung) ist gewählt, mit Grund, Urheber und Detail.
  await expect(row(page, /^Anchor/)).toHaveAttribute("aria-current", "page");
  await expect(row(page, /^Anchor/)).toContainText("Fixes your feedback");
  await expect(row(page, /^Anchor/)).toContainText("comfy-bot");
  await expect(row(page, /^Hangar Gate/)).toBeVisible();
  await expect(heading(page, "Anchor")).toBeVisible();
  await expect(page.getByText("Your turn")).toBeVisible();
  await expect(
    page.getByText("ComfyUI reports your feedback as fixed in version 2."),
  ).toBeVisible();

  // Vorher und Nachher sind sichtbar, dazu was der Agent geändert hat.
  await expectBeforeAndAfter(page, "Anchor");
  const changes = page.getByRole("region", { name: "What ComfyUI changed" });
  await expect(changes).toContainText("a rusty anchor, teal patina");
  await expect(changes).toContainText("more blue");

  // Tastatur: J und K wechseln den Eintrag.
  await expect(decisions(page)).toBeVisible();
  await page.keyboard.press("j");
  await expect(heading(page, "Hangar Gate")).toBeVisible();
  await expect(row(page, /^Hangar Gate/)).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("2 of 2", { exact: true })).toBeVisible();
  await page.keyboard.press("k");
  await expect(heading(page, "Anchor")).toBeVisible();
  await expect(page.getByText("1 of 2", { exact: true })).toBeVisible();

  // Die Hilfe listet die Tasten dieser Ansicht.
  await page.keyboard.press("Shift+?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  for (const key of ["j", "k", "f", "x", "c"]) {
    await expect(help.locator("kbd", { hasText: new RegExp(`^${key}$`) })).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();

  // F gibt frei: Der Eintrag verschwindet, der nächste ist gewählt, die Zähler folgen.
  await page.keyboard.press("f");
  await expect(heading(page, "Hangar Gate")).toBeVisible();
  await expect(row(page, /^Anchor/)).toHaveCount(0);
  await expect(page.getByText("1 of 1", { exact: true })).toBeVisible();
  for (const counter of counts(page, 1)) await expect(counter).toBeVisible();
  // Entscheidung und Zähler werden per `aria-live` angesagt, der Wechsel auch.
  const live = page.locator("[aria-live=polite]");
  await expect(live.filter({ hasText: "Anchor, version 2: Approved." })).toHaveCount(1);
  await expect(live.filter({ hasText: "Hangar Gate, 1 of 1" })).toHaveCount(1);
  await expect(live.filter({ hasText: "Waiting for you: 1. Waiting for agents: 0." })).toHaveCount(
    1,
  );
  // Der Fokus ist nicht verloren: Er liegt auf der Überschrift des Details.
  await expect(heading(page, "Hangar Gate")).toBeFocused();

  // Beim Server ist die Version freigegeben.
  const approved = unwrap(
    await data.client.api.GET("/assets/{id}", { params: { path: { id: anchor.id } } }),
  );
  expect(approved).toMatchObject({ status: "approved", currentVersion: 2 });

  // Der letzte Eintrag: Verwerfen fragt nach einem Grund; danach ist alles erledigt.
  await page.keyboard.press("x");
  const dialog = page.getByRole("dialog", { name: "Reject version 1" });
  await dialog.getByLabel("Reason (optional)").fill("Too dark");
  await dialog.getByRole("button", { name: "Reject", exact: true }).click();
  await expect(page.getByRole("heading", { name: "All done", level: 2 })).toBeFocused();
  await expect(entries(page)).toHaveCount(0);
  await expect(tab(page, "Waiting for you 0")).toBeVisible();
  const history = unwrap(
    await data.client.api.GET("/assets/{id}/status-history", { params: { path: { id: gate.id } } }),
  ).items;
  expect(history.at(-1)).toMatchObject({ to: "rejected", reason: "Too dark" });

  // Versionen in Prüfung findet man in der Bibliothek des Projekts; Filter und Sortierung stehen in der Adresse.
  await page.goto("/bibliothek?project=space-boys&status=review&sort=updated");
  await expect(hitRow(page, "Hull")).toBeVisible();
  await expect(page.locator("main").getByLabel("Status", { exact: true })).toHaveValue("review");
  await expect(hitRow(page, "Anchor")).toHaveCount(0);
  await expect(hitRow(page, "Hangar Gate")).toHaveCount(0);
});

/**
 * Der Kreislauf: Der Agent meldet dein Feedback in Version 1 als erledigt. Du kommentierst diese Version noch einmal (`C`)
 * und gibst den Ball damit dem Agenten zurück; der Eintrag wandert zu „Wartet auf Agenten“, der Agent liefert Version 2
 * und meldet den neuen Thread als erledigt, und der Eintrag steht wieder bei „Wartet auf dich“, mit „Behebt dein
 * Feedback“, dem Thread und „Reopen“.
 */
test("inbox: a comment on a reported fix hands the entry to the agent, the next fix brings it back", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Boys");
  const rainer = await seedAsHuman(page, baseURL);
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const anchor = await comfy.createFile("space-boys", "Anchor", {
    path: "anchor.png",
    data: image(RED),
  });
  await reportFix(rainer, comfy, anchor.id, 1, { body: "The anchor is too small." });

  await page.goto("/");
  await expect(heading(page, "Anchor")).toBeVisible();
  await expect(row(page, /^Anchor/)).toContainText("Fixes your feedback");
  await expect(decisions(page)).toBeVisible();

  // Kommentieren: C öffnet den Editor im Fokus, der Kommentar legt den Ball zum Agenten.
  await page.keyboard.press("c");
  const editor = page.getByRole("combobox", { name: "New comment" });
  await expect(editor).toBeFocused();
  await editor.fill("The rust is too orange, please use more blue.");
  await page
    .getByRole("region", { name: "Your feedback" })
    .getByRole("button", { name: "Comment", exact: true })
    .click();
  await expect(page.getByRole("heading", { name: "All done", level: 2 })).toBeVisible();
  await expect(tab(page, "Waiting for you 0")).toBeVisible();
  await expect(tab(page, "Waiting for agents 1")).toBeVisible();

  // Bei „Wartet auf Agenten“: der Eintrag mit seinem Grund, der Thread, keine Entscheidungsleiste, aber „Follow up“.
  await tab(page, "Waiting for agents 1").click();
  await expect(page).toHaveURL(/\?side=agents/);
  await expect(row(page, /^Anchor/)).toContainText("Open thread");
  await expect(page.getByText("ComfyUI's turn")).toBeVisible();
  await expect(page.getByText("Your open threads are waiting for ComfyUI.")).toBeVisible();
  await expect(page.getByText("The rust is too orange, please use more blue.")).toBeVisible();
  await expect(decisions(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Follow up/ })).toBeVisible();
  await expect(mainNav(page).getByRole("link", { name: "Waiting for agents 1" })).toHaveAttribute(
    "aria-current",
    "page",
  );

  // Der Agent liefert Version 2 und meldet den offenen Thread als in ihr erledigt.
  await comfy.client.uploadVersion(anchor.id, [{ path: "anchor-v2.png", data: image(BLUE) }], {
    note: "more blue",
  });
  const thread = (await comfy.commentsOf(anchor.id)).find(
    (c) => c.parentId === null && c.state === "open",
  );
  if (!thread) throw new Error("Der Kommentar fehlt");
  await comfy.resolveComment(thread.id, 2);

  await page.goto("/");
  await expect(row(page, /^Anchor/)).toContainText("Fixes your feedback");
  await expect(
    page.getByText("ComfyUI reports your feedback as fixed in version 2."),
  ).toBeVisible();
  for (const counter of counts(page, 1)) await expect(counter).toBeVisible();
  await expectBeforeAndAfter(page, "Anchor");
  // Dein Feedback: der Thread, vom Agenten in Version 2 erledigt (der in Version 1 erledigte gehört nicht mehr dazu);
  // „Erledigt bestätigen“ gibt es nicht, nur „Reopen“.
  const feedback = page.getByRole("region", { name: "Your feedback · 1 thread" });
  await expect(feedback).toContainText("The rust is too orange, please use more blue.");
  await expect(feedback).toContainText("fixed in");
  await expect(feedback.getByRole("button", { name: "Reopen" })).toBeVisible();
  await expect(page.getByRole("button", { name: /confirm/i })).toHaveCount(0);

  // Freigeben: alles erledigt.
  await page.keyboard.press("f");
  await expect(page.getByRole("heading", { name: "All done", level: 2 })).toBeVisible();
  expect(
    unwrap(await data.client.api.GET("/assets/{id}", { params: { path: { id: anchor.id } } })),
  ).toMatchObject({ status: "approved" });
});

/**
 * Sets (ADR 0020, 0021): Im Eingang wartet nur ein Set ohne Favorit des Agenten, denn dann überlässt er dir die Wahl; eines
 * mit Favorit steht nur im Projekt (Reiter „Candidate sets“). Die Kandidaten stehen im Eintrag: Nehmen wählt einen (er
 * wird eine Version des Ziels), + Behalten macht ein eigenes Asset und bleibt im Set; Nehmen geht zum nächsten Eintrag.
 * Jede Aktion geht nach 5 s zum Server.
 */
test("inbox: only sets without the agent's favorite wait; Take picks a candidate, Keep stays; the next entry follows", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(90_000);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Boys");
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const { set: hull } = await comfy.createCandidateSet("space-boys", "Hull run 1", 3);
  // Mit Favorit gilt der Favorit: Dieses Set wartet auf niemanden.
  const { set: wing } = await comfy.createCandidateSet("space-boys", "Wing run 1", 2);
  await comfy.setFavorite(wing.id, 1);
  const { set } = await comfy.createCandidateSet("space-boys", "Ship run 2", 3);

  await page.goto("/");
  await expect(heading(page, "Ship run 2")).toBeVisible();
  for (const counter of counts(page, 2)) await expect(counter).toBeVisible();
  await expect(row(page, /^Hull run 1/)).toBeVisible();
  await expect(row(page, /^Wing run 1/)).toHaveCount(0);
  await expect(row(page, /^Ship run 2/)).toContainText("3 candidates");
  await expect(
    page.getByText("ComfyUI leaves the choice among 3 candidates to you."),
  ).toBeVisible();
  const candidates = page.getByRole("list", { name: "Candidates" });
  await expect(candidates.getByRole("listitem")).toHaveCount(3);
  // Ohne Favorit gibt es noch keine Wahl und damit kein Passt.
  await expect(page.getByRole("region", { name: "Decision" })).toContainText("No pick yet");
  await expect(page.getByRole("button", { name: /^Looks good/ })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Open contact sheet" })).toHaveAttribute(
    "href",
    new RegExp(`/p/space-boys/sets/${set.slug}`),
  );
  expect(await noOverflow(page)).toBe(true);

  // + Behalten an #3: ein neues Asset nach dem Dateinamen; die Ansicht bleibt im Set.
  await candidates.getByRole("button", { name: "Keep candidate 3" }).click();
  await expect(heading(page, "Ship run 2")).toBeVisible();
  const kept = heldNotice(page).filter({ hasText: "Kept: #3" });
  await expect(kept).toHaveAttribute("data-state", "done", SENT);
  await expect(kept.getByRole("link", { name: "Open asset" })).toHaveAttribute(
    "href",
    "/p/space-boys/a/ship-run-2-3",
  );
  expect((await data.candidateSet(set.id)).candidates[2]?.promoted?.ref).toBe(
    "space-boys/ship-run-2-3",
  );
  await expect(heading(page, "Ship run 2")).toBeVisible();

  // Nehmen an #1: Der nächste Eintrag rückt sofort nach; nach 5 s ist #1 die erste Version des Ziels, das mit der Wahl
  // entsteht (Name aus dem Set).
  await candidates.getByRole("button", { name: "Take candidate 1" }).click();
  await expect(heading(page, "Hull run 1")).toBeVisible();
  await expect(row(page, /^Ship run 2/)).toHaveCount(0);
  const taken = heldNotice(page).filter({ hasText: "Taken: #1 · Ship run 2" });
  await expect(taken).toHaveAttribute("data-state", "done", SENT);
  const decided = await data.candidateSet(set.id);
  expect(decided).toMatchObject({
    pick: 1,
    favorite: null,
    decision: { kind: "picked", pick: { number: 1, version: 1 } },
    target: { name: "Ship", version: 1 },
  });
  const [version] = await data.versions(decided.target?.id ?? "");
  expect(version?.provenance.candidate).toMatchObject({ number: 1 });

  // Nehmen am nächsten Set, danach ist der Eingang leer.
  await expect(page.getByRole("region", { name: "Decision" })).toContainText("No pick yet");
  await candidates.getByRole("button", { name: "Take candidate 2" }).click();
  await expect(page.getByRole("heading", { name: "All done", level: 2 })).toBeVisible();
  await expect(heldNotice(page).filter({ hasText: "Taken: #2 · Hull run 1" })).toHaveAttribute(
    "data-state",
    "done",
    SENT,
  );
  expect((await data.candidateSet(hull.id)).decision).toMatchObject({
    kind: "picked",
    pick: { number: 2 },
    favorite: null,
  });
  await page.reload();
  await expect(page.getByRole("heading", { name: "All done", level: 2 })).toBeVisible();
  await expect(tab(page, "Waiting for you 0")).toBeVisible();

  // Das Set mit Favorit steht unentschieden im Projekt, im Reiter „Candidate sets“.
  await page.goto("/p/space-boys");
  await page
    .getByRole("navigation", { name: "Project views" })
    .getByRole("link", { name: "Candidate sets" })
    .click();
  await expect(setCard(page, "Wing run 1")).toBeVisible();
  expect((await data.candidateSet(wing.id)).decision).toBeNull();
});

test("inbox: None fits with a reason; the set leaves Waiting for you and shows under Waiting for agents", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(60_000);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Boys");
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  // Ohne Favorit: Nur so wartet das Set auf dich (ADR 0021), und es gibt keine Wahl, die verworfen würde.
  const { set } = await comfy.createCandidateSet("space-boys", "Ship run 1", 2);

  await page.goto("/");
  await expect(heading(page, "Ship run 1")).toBeVisible();
  // Die Tasten gelten erst, wenn die Kandidaten geladen sind; die Überschrift steht schon vorher.
  await expect(page.getByRole("region", { name: "Decision" })).toContainText("No pick yet");
  await page.keyboard.press("x");
  const dialog = page.getByRole("dialog", { name: "None fits" });
  await expect(dialog).toContainText("Tell ComfyUI what is wrong.");
  await expect(dialog).not.toContainText("is rejected");
  await dialog.getByRole("button", { name: "Style" }).click();
  await dialog.getByRole("textbox", { name: /^Note for ComfyUI/ }).fill("Zu viel Rost");
  await dialog.getByRole("button", { name: /^None fits/ }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("heading", { name: "All done", level: 2 })).toBeVisible();
  await expect(heldNotice(page)).toHaveAttribute("data-state", "done", SENT);

  expect((await data.candidateSet(set.id)).decision).toMatchObject({
    kind: "none",
    reasons: ["style"],
    note: "Zu viel Rost",
    pick: null,
  });
  await expect(tab(page, "Waiting for you 0")).toBeVisible();

  // „Wartet auf Agenten“: das Set (keiner passt, noch kein Folge-Set); ohne Wahl gibt es keine verworfene Version.
  await tab(page, "Waiting for agents 1").click();
  await expect(row(page, /^Ship run 1/)).toContainText("None fits");
  await row(page, /^Ship run 1/).click();
  await expect(page.getByRole("region", { name: "Decided" })).toContainText("Decided: none fits");
  await expect(page.getByRole("region", { name: "Decided" })).toContainText("Zu viel Rost");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  /** Am Handy ist je Liste und Detail die ganze Seite: Tippen öffnet, „Back to the inbox“ geht zurück. */
  test("inbox: one column, tap opens an entry, the decision bar is usable", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Space Boys");
    const rainer = await seedAsHuman(page, baseURL);
    const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
    for (const name of ["Hangar Gate", "Anchor"]) {
      const asset = await comfy.createFile("space-boys", name, {
        path: `${name.toLowerCase().replace(" ", "-")}.png`,
        data: image(RED),
      });
      // Der Anker hat eine zweite Version: Dann gibt es „Vorher und Nachher“ mit seinen Schaltern.
      if (name === "Anchor") {
        await comfy.client.uploadVersion(asset.id, [{ path: "anchor-v2.png", data: image(BLUE) }]);
      }
      await reportFix(rainer, comfy, asset.id, name === "Anchor" ? 2 : 1, { on: 1 });
    }

    await page.goto("/");
    // Liste: einspaltig, ohne seitliches Scrollen; das Detail ist nicht da.
    await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
    await expect(row(page, /^Anchor/)).toBeVisible();
    await expect(page.getByRole("heading", { name: "Anchor", level: 2 })).toBeHidden();
    expect(await noOverflow(page)).toBe(true);
    const list = await row(page, /^Anchor/).boundingBox();
    expect(list && list.width <= 390 && list.height >= 44).toBe(true);

    // Antippen öffnet den Eintrag; die Liste ist weg, die Leiste ist in der Schublade. Der Fokus ist nicht an die
    // verborgene Zeile gebunden, er liegt auf der Überschrift des Details.
    await row(page, /^Anchor/).tap();
    await expect(heading(page, "Anchor")).toBeVisible();
    await expect(heading(page, "Anchor")).toBeFocused();
    await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeHidden();
    await expect(decisions(page)).toBeVisible();
    expect(await noOverflow(page)).toBe(true);
    // Alles, was man antippt, ist mindestens 44 Punkte hoch: die Leiste und die Schalter des Vergleichs.
    const touch = [
      ...(await decisions(page).getByRole("button").all()),
      ...(await page.getByRole("group", { name: "View" }).getByRole("button").all()),
    ];
    expect(touch.length).toBeGreaterThanOrEqual(5);
    for (const button of touch) {
      const box = await button.boundingBox();
      expect(box && box.height >= 44 && box.x >= 0 && box.x + box.width <= 390).toBe(true);
    }

    // Zurück zur Liste (der Fokus liegt dort auf der gewählten Zeile), dann freigeben: Die Ansicht bleibt beim nächsten.
    await page.getByRole("button", { name: "Back to the inbox" }).tap();
    await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
    await expect(row(page, /^Anchor/)).toBeFocused();
    await row(page, /^Anchor/).tap();
    await decisions(page).getByRole("button", { name: "Approve" }).tap();
    await expect(heading(page, "Hangar Gate")).toBeVisible();
    await expect(page).toHaveURL(/entry=space-boys%2Fhangar-gate/);
    expect(await noOverflow(page)).toBe(true);
  });
});

/** Nirgends gibt es Zuweisung oder Fälligkeit: Weder die Seite noch die API des Eingangs kennen sie. */
test("inbox: nothing is assigned and nothing is due", async ({ page, baseURL }) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Boys");
  const rainer = await seedAsHuman(page, baseURL);
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const asset = await comfy.createFile("space-boys", "Anchor", {
    path: "anchor.png",
    data: image(RED),
  });
  await reportFix(rainer, comfy, asset.id, 1);

  await page.goto("/");
  await expect(decisions(page)).toBeVisible();
  const text = (await page.locator("main").innerText()).toLowerCase();
  expect(text).not.toMatch(/assign|due date|deadline|overdue|zugewiesen|fällig/);

  // Die API liefert im Eingang kein Feld dafür (`GET /inbox` mit der Sitzung des Browsers).
  const response = await page.request.get("/api/v1/inbox?side=me");
  expect(response.status()).toBe(200);
  const [entry] = (await response.json()).items as Record<string, unknown>[];
  expect(Object.keys(entry ?? {}).filter((key) => /assign|due|deadline/i.test(key))).toEqual([]);
});

/** Eine Zeile der Liste ist für die Tastatur ein Link: Tab erreicht sie, Enter wählt sie. */
test("inbox: the entries are links that the keyboard reaches", async ({ page, baseURL }) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Boys");
  const rainer = await seedAsHuman(page, baseURL);
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  for (const name of ["Hangar Gate", "Anchor"]) {
    const asset = await comfy.createFile("space-boys", name, {
      path: `${name.toLowerCase().replace(" ", "-")}.png`,
      data: image(RED),
    });
    await reportFix(rainer, comfy, asset.id, 1);
  }
  await page.goto("/");
  await expect(heading(page, "Anchor")).toBeVisible();

  const gate: Locator = row(page, /^Hangar Gate/);
  await gate.focus();
  await page.keyboard.press("Enter");
  await expect(heading(page, "Hangar Gate")).toBeVisible();
  await expect(page).toHaveURL(/entry=space-boys%2Fhangar-gate/);

  // Die Bühne des Viewers behält die Tasten (Pfeile, +/−); Esc holt den Fokus heraus, danach wechselt K wieder.
  const stage = page.getByRole("application").first();
  await expect(stage).toBeVisible({ timeout: 15_000 });
  await stage.focus();
  await page.keyboard.press("k");
  await expect(heading(page, "Hangar Gate")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(heading(page, "Hangar Gate")).toBeFocused();
  await page.keyboard.press("k");
  await expect(heading(page, "Anchor")).toBeVisible();
});

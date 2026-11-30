// Die Asset-Seite nach ADR 0029 (#400): Reiter in der Adresse, Versionsleiste, Menü „…“, Kürzel aus jedem Reiter und der
// Sprung zu einem Thread. Was die Panels zeigen, prüft `asset-detail.test.tsx`.
import type { Version } from "@kiste/api";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
  assetMenu,
  chooseAssetAction,
  comment,
  type FakeState,
  fakeServer,
  hit,
  project,
  renderApp,
  version,
} from "./test-utils";

const SPACE = project("space-boys", { name: "Space Boys" });
const MOON = project("moon-base", { name: "Moon Base" });
const HULL = hit("space-boys", "Hull", { status: "approved", currentVersion: 2 });
const RAINER = { id: "u1", handle: "rainer", name: "Rainer", kind: "human" } as const;
const V1 = version(HULL.id, 1, { creator: RAINER, createdBy: RAINER.id });
const V2 = version(HULL.id, 2, { status: "approved" });

afterEach(cleanup);

async function open(path = "/p/space-boys/a/hull", extra: Partial<FakeState> = {}) {
  const versions: Version[] = [V1, V2];
  const calls = fakeServer({
    loggedIn: true,
    projects: [SPACE, MOON],
    assets: [HULL],
    versions: { [HULL.id]: versions },
    ...extra,
  });
  const router = renderApp(path);
  const page = within(await screen.findByRole("main"));
  await page.findByRole("heading", { name: "Hull", level: 1 });
  await page.findByRole("region", { name: "Versions" });
  return { calls, router, page };
}

/** Der gewählte Reiter rechts neben der Bühne (ADR 0029). */
const selectedTab = () =>
  screen.getAllByRole("tab").find((tab) => tab.getAttribute("aria-selected") === "true")
    ?.textContent;
/** Der sichtbare Inhalt der Reiter: das Panel mit `data-state="active"` (die übrigen sind nur verborgen). */
const activePanel = () =>
  within(
    screen
      .getAllByRole("tabpanel")
      .find((panel) => panel.dataset.state === "active") as HTMLElement,
  );
/** Radix wählt einen Reiter auf `mousedown` (linke Taste). */
const pickTab = (name: string | RegExp) =>
  fireEvent.mouseDown(screen.getByRole("tab", { name }), { button: 0 });
const press = (key: string, target: Element = document.body) =>
  fireEvent.keyDown(target, { key, bubbles: true, cancelable: true });

test("Reiter: Details zuerst, der Wechsel steht in der Adresse (ohne neuen Verlaufseintrag), alte Adressen bleiben gültig", async () => {
  const { router } = await open();
  expect(selectedTab()).toBe("Details");
  await waitFor(() =>
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Details",
      "Versions2",
      "Comments0",
    ]),
  );
  // Die Zahl steht im Namen getrennt vom Wort.
  expect(screen.getByRole("tab", { name: "Versions, 2" })).toBeTruthy();
  expect(screen.getByRole("tab", { name: "Comments, 0" })).toBeTruthy();
  // Alle Inhalte stehen im Baum (ihre Kürzel gelten aus jedem Reiter), sichtbar ist einer.
  expect(screen.getAllByRole("tabpanel")).toHaveLength(3);
  expect(activePanel().getByRole("region", { name: "Files" })).toBeTruthy();

  const before = router.history.length;
  pickTab(/Versions/);
  await waitFor(() => expect(router.state.location.search).toEqual({ tab: "versions" }));
  expect(selectedTab()).toBe("Versions2");
  expect(activePanel().getByRole("region", { name: "Versions" })).toBeTruthy();
  expect(router.history.length).toBe(before);

  // Ein Link der Liste wechselt die Version und bleibt im Reiter.
  fireEvent.click(activePanel().getByRole("link", { name: "Version 1" }));
  await waitFor(() => expect(router.state.location.search).toEqual({ v: 1, tab: "versions" }));
  expect(selectedTab()).toBe("Versions2");

  // Zurück zu Details: Der Standard steht nicht in der Adresse.
  pickTab("Details");
  await waitFor(() => expect(router.state.location.search).toEqual({ v: 1 }));

  // Ungültiges fällt auf Details; ein Reiter in der Adresse gilt auch beim Öffnen.
  router.history.push("/p/space-boys/a/hull?v=2&tab=nonsense");
  await waitFor(() => expect(selectedTab()).toBe("Details"));
  router.history.push("/p/space-boys/a/hull?tab=comments");
  await waitFor(() => expect(selectedTab()).toMatch(/^Comments/));
});

test("Versionsleiste: neueste zuerst, die angezeigte markiert; ein Klick wechselt die Version und behält den Reiter", async () => {
  const { router } = await open("/p/space-boys/a/hull?tab=comments");
  const strip = () => within(screen.getByRole("navigation", { name: "Version strip" }));
  const links = strip().getAllByRole("link");
  expect(links.map((link) => link.textContent)).toEqual([
    expect.stringMatching(/^v2Current/),
    expect.stringMatching(/^v1Rainer · /),
  ]);
  expect(links[0]?.getAttribute("aria-current")).toBeTruthy();
  expect(links[1]?.getAttribute("aria-current")).toBeNull();
  expect(strip().getByRole("button", { name: "Upload new version" })).toBeTruthy();

  fireEvent.click(links[1] as HTMLElement);
  await waitFor(() => expect(router.state.location.search).toEqual({ v: 1, tab: "comments" }));
  expect(selectedTab()).toMatch(/^Comments/);
  await waitFor(() =>
    expect(strip().getAllByRole("link")[1]?.getAttribute("aria-current")).toBeTruthy(),
  );
});

test("Menü „…“: die seltenen Aktionen; „Upload new version“ wählt eine Datei und fragt nach der Notiz", async () => {
  await open();
  const input = screen
    .getByRole("button", { name: "More actions" })
    .parentElement?.querySelector("input[type=file]") as HTMLInputElement;
  const menu = await assetMenu();
  expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "Upload new version",
    "Guest link",
    "Move",
    "Needed for …",
    "Archive",
    "Move to trash",
  ]);
  // Der Eintrag klickt das Dateifeld neben dem Menü; die gewählte Datei geht wie beim Ziehen an den Dialog mit der Notiz.
  const click = vi.spyOn(input, "click");
  fireEvent.click(menu.getByRole("menuitem", { name: "Upload new version" }));
  expect(click).toHaveBeenCalled();
  fireEvent.change(input, {
    target: { files: [new File(["x"], "hull-v3.png", { type: "image/png" })] },
  });
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByRole("button", { name: "Upload" })).toBeTruthy();
});

test("Menü „…“: Der Dialog öffnet nach dem Menü, Esc gibt den Fokus an den Knopf „…“ zurück", async () => {
  await open();
  await chooseAssetAction("Move");
  const dialog = await screen.findByRole("dialog", { name: "Move asset" });
  expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "More actions" })),
  );
});

test("Menü „…“: ohne Schreibrecht kein Menü; ohne Admin-Recht kein Verschieben; gebraucht: kein Papierkorb", async () => {
  await open("/p/space-boys/a/hull", {
    me: { isAdmin: false },
    projects: [project("space-boys", { name: "Space Boys", role: "viewer" })],
  });
  await screen.findByText("In this project you can only view.");
  expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
  cleanup();

  await open("/p/space-boys/a/hull", {
    me: { isAdmin: false },
    projects: [project("space-boys", { name: "Space Boys", role: "editor" }), MOON],
    assets: [{ ...HULL, needed: { purpose: "itch", at: "2026-01-01T00:00:00.000Z", by: null } }],
  });
  await waitFor(async () =>
    expect((await assetMenu()).getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Upload new version",
      "Guest link",
      "Change purpose",
      "Archive",
    ]),
  );
  // Der Zweck steht als Anhänger im Kopf.
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  expect(await screen.findByText("Needed for itch")).toBeTruthy();
});

test("Kürzel aus jedem Reiter: c öffnet „Kommentare“ mit dem Editor; r (im Kopf) den Dialog zum Verwerfen", async () => {
  const { router } = await open("/p/space-boys/a/hull?tab=versions");
  press("c");
  expect(await screen.findByRole("combobox", { name: "New comment" })).toBeTruthy();
  expect(selectedTab()).toMatch(/^Comments/);
  await waitFor(() => expect(router.state.location.search).toEqual({ tab: "comments" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  // Freigeben und Verwerfen stehen im Kopf, nicht in einem Reiter: Ihre Kürzel gelten überall.
  pickTab(/Versions/);
  await waitFor(() => expect(selectedTab()).toBe("Versions2"));
  press("r");
  expect(await screen.findByRole("dialog", { name: /Reject version 2/ })).toBeTruthy();
});

test("Sprung zu einem Thread (?thread=): „Kommentare“ offen, auch für eine andere Version und erledigt; der Thread hat den Fokus", async () => {
  const { router } = await open("/p/space-boys/a/hull?thread=c-old", {
    comments: [
      comment(HULL.id, "c-now", { version: 2, body: "Zur aktuellen" }),
      comment(HULL.id, "c-old", { version: 1, body: "Zur ersten", state: "resolved" }),
    ],
  });
  expect(selectedTab()).toMatch(/^Comments/);
  const item = (await screen.findByText("Zur ersten")).closest("li[id^=thread-]") as HTMLElement;
  await waitFor(() => expect(document.activeElement).toBe(item));
  expect(item.dataset.targeted).toBe("true");
  // Der Thread gehört zu Version 1: Das Panel zeigt alle Versionen, die erledigten aufgeklappt.
  expect((screen.getByRole("checkbox", { name: "All versions" }) as HTMLInputElement).checked).toBe(
    true,
  );
  expect(screen.getByText("Zur aktuellen")).toBeTruthy();

  // Ein Wechsel der Version (Leiste oder `j`) verlässt den Sprung, „Kommentare“ bleibt und steht in der Adresse.
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Version strip" })).getAllByRole(
      "link",
    )[1] as HTMLElement,
  );
  await waitFor(() => expect(router.state.location.search).toEqual({ v: 1, tab: "comments" }));
  expect(selectedTab()).toMatch(/^Comments/);
  press("k");
  await waitFor(() => expect(router.state.location.search).toEqual({ v: 2, tab: "comments" }));
  expect(selectedTab()).toMatch(/^Comments/);

  // Wer den Reiter wechselt, verlässt den Sprung.
  pickTab("Details");
  await waitFor(() => expect(router.state.location.search).toEqual({ v: 2 }));
  expect(selectedTab()).toBe("Details");
});

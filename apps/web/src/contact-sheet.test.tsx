import type { Candidate } from "@kiste/api";
import { focusManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, expect, test } from "vitest";
import {
  type Call,
  candidate,
  comment,
  type FakeState,
  fakeServer,
  hit,
  project,
  renderApp,
  THUMB,
} from "./test-utils";

const SPACE = project("space-boys", { name: "Space Boys" });
const SET = hit("space-boys", "Anchor Run", {
  id: "set1",
  kind: "candidate_set",
  currentVersion: 12,
});
const PATH = "/p/space-boys/sets/anchor-run";
const PROMOTED = {
  versionId: "x",
  assetId: "a-x",
  ref: "space-boys/x",
  version: 1,
  by: null,
  at: "2026-10-19T12:00:00.000Z",
};

/** 12 Kandidaten mit Seed `1000 + n` und Prompt `anchor variante n`; `marks` überschreibt einzelne (nach Nummer). */
const candidates = (marks: Record<number, Partial<Candidate>> = {}) =>
  Array.from({ length: 12 }, (_, i) =>
    candidate("set1", i + 1, {
      provenance: { seed: 1000 + i + 1, prompt: `anchor variante ${i + 1}` },
      ...marks[i + 1],
    }),
  );

afterEach(cleanup);

const server = (extra: Partial<FakeState> = {}) =>
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [SET],
    versions: { set1: candidates() },
    ...extra,
  });

/** Öffnet den Kontaktabzug und wartet, bis das Raster da ist. */
async function open(path = PATH, extra: Partial<FakeState> = {}) {
  const calls = server(extra);
  const router = renderApp(path);
  await screen.findByRole("heading", { name: "Anchor Run", level: 1 });
  await screen.findByRole("list", { name: "Candidates" });
  return { calls, router };
}
/** Öffnet die Adresse und wartet nur auf den Kopf des Sets (für Ansichten ohne Raster). */
async function openHeader(path: string, extra: Partial<FakeState> = {}) {
  const calls = server(extra);
  const router = renderApp(path);
  await screen.findByRole("heading", { name: "Anchor Run", level: 1 });
  return { calls, router };
}
/** Öffnet die Einzelansicht von Kandidat `n` und wartet, bis ihre Überschrift da ist. */
async function openSingle(n: number, extra: Partial<FakeState> = {}) {
  const calls = server(extra);
  const router = renderApp(`${PATH}?c=${n}`);
  await screen.findByRole("heading", { name: `Candidate ${n} of 12`, level: 2 });
  return { calls, router };
}

const press = (target: Element, init: KeyboardEventInit) =>
  fireEvent.keyDown(target, { bubbles: true, cancelable: true, ...init });
/** Eine Taste auf der Seite (kein Eingabefeld hat den Fokus). */
const key = (name: string, target: Element = document.body) => press(target, { key: name });
const tile = (n: number) => document.querySelector(`li[data-number="${n}"]`) as HTMLElement;
const tileLink = (n: number) => within(tile(n)).getByRole("link");
/** Die Nummer der hervorgehobenen Kachel. */
const highlighted = () =>
  document.querySelector('li[aria-current="true"]')?.getAttribute("data-number");
const numbers = () =>
  [...document.querySelectorAll("li[data-number]")].map((li) =>
    Number(li.getAttribute("data-number")),
  );
const patches = (calls: Call[]) =>
  calls.filter((c) => c.route === "PATCH /candidate-sets/set1/candidates");
/** Die Entscheidungsleiste unten; die Marke „n selected“ steht nur da, solange etwas gewählt ist. */
const decisionBar = () => within(screen.getByRole("region", { name: "Decision" }));
/** Die Ansage für Screenreader (die Live-Region der Seite; die Panels haben eigene Statusanzeigen). */
const announced = () => document.querySelector("[data-slot=announcement]")?.textContent;
const selectBox = (n: number) =>
  within(tile(n)).getByRole("checkbox", { name: `Select candidate ${n}` }) as HTMLInputElement;
/** Die Parameter der Adresse eines Links. */
const query = (link: Element) =>
  Object.fromEntries(new URL(link.getAttribute("href") ?? "", "http://kiste.test").searchParams);
/** Der Zustand eines Schalters der Einzelansicht (`aria-pressed`). */
const pressed = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-pressed");
/** Wartet, bis die Anfragen der Markierungen durch sind. */
const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
/** Ein Tor, das die Antworten der Markierungen zurückhält, bis `release` aufgerufen wird. */
function gate() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release: () => release() };
}
const PATCH = "PATCH /candidate-sets/set1/candidates";
const LIST = "GET /candidate-sets/set1";
const failuresText = () => screen.getByRole("alert").textContent;
/** Die Einträge der Meldung abgelehnter Markierungen: einer je Anfrage. */
const failureItems = () => within(screen.getByRole("alert")).getAllByRole("listitem");

// Der erste Test der Datei lädt die Routen-Chunks kalt; auf dem NAS-Runner braucht er dafür mehrere Sekunden.
test("Raster: alle Kandidaten nach Nummer, lazy geladene Thumbnails, Markierungen und Übernahme sichtbar", async () => {
  await open(PATH, {
    versions: {
      set1: candidates({
        2: { mark: "favorite" },
        3: { mark: "rejected" },
        4: { promoted: PROMOTED },
        5: { thumbnailSha256: null },
      }),
    },
  });

  expect(numbers()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  // Der Name der Kachel nennt Nummer, Markierung und Übernahme; sie führt zur Einzelansicht.
  expect(tileLink(1).getAttribute("aria-label")).toBe("Candidate 1");
  expect(tileLink(2).getAttribute("aria-label")).toBe("Candidate 2, Favorite");
  expect(tileLink(3).getAttribute("aria-label")).toBe("Candidate 3, Rejected");
  expect(tileLink(4).getAttribute("aria-label")).toBe("Candidate 4, Promoted");
  expect(tileLink(2).getAttribute("href")).toBe(`${PATH}?c=2`);
  // Thumbnails laden erst, wenn sie ins Bild kommen; ohne Thumbnail steht ein Platzhalter da.
  const images = [...document.querySelectorAll<HTMLImageElement>("li[data-number] img")];
  expect(images).toHaveLength(11);
  for (const img of images) {
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(img.getAttribute("src")).toBe(`/api/v1/blobs/${THUMB}`);
  }
  expect(tile(5).querySelector("img")).toBeNull();
  // Übernommene lassen sich nicht auswählen; die erste Kachel ist hervorgehoben.
  expect(selectBox(4).disabled).toBe(true);
  expect(selectBox(1).disabled).toBe(false);
  expect(highlighted()).toBe("1");
  // Fortschritt im Kopf.
  expect(screen.getByText("10 open · 1 favorited · 1 rejected · 1 promoted")).toBeTruthy();
  // Auf dem Handy zwei Spalten, ab `sm` so viele, wie passen; der Standard ist die mittlere Größe.
  const grid = screen.getByRole("list", { name: "Candidates" });
  expect(grid.className).toContain("grid-cols-2");
  expect(grid.className).toContain("minmax(11rem,1fr)");
  // Kein Statusknopf an einem Set.
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
}, 30_000);

test("Filter alle/offen/Favoriten/verworfen stehen in der Adresse und bleiben nach dem Neuladen", async () => {
  const marks = {
    2: { mark: "favorite" },
    3: { mark: "rejected" },
    6: { mark: "favorite" },
  } as const;
  const { router } = await open(PATH, { versions: { set1: candidates(marks) } });

  const filter = within(screen.getByRole("group", { name: "Filter by mark" }));
  // Die Zähler stehen an den Schaltflächen.
  for (const name of ["All (12)", "Open (9)", "Favorites (2)", "Rejected (1)"]) {
    expect(filter.getByRole("button", { name })).toBeTruthy();
  }
  expect(filter.getByRole("button", { name: "All (12)" }).getAttribute("aria-pressed")).toBe(
    "true",
  );

  fireEvent.click(filter.getByRole("button", { name: "Favorites (2)" }));
  await waitFor(() => expect(numbers()).toEqual([2, 6]));
  expect(router.state.location.search).toMatchObject({ mark: "favorite" });
  expect(filter.getByRole("button", { name: "Favorites (2)" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  fireEvent.click(filter.getByRole("button", { name: "Open (9)" }));
  await waitFor(() => expect(numbers()).toEqual([1, 4, 5, 7, 8, 9, 10, 11, 12]));
  expect(router.state.location.search).toMatchObject({ mark: "none" });
  fireEvent.click(filter.getByRole("button", { name: "Rejected (1)" }));
  await waitFor(() => expect(numbers()).toEqual([3]));
  fireEvent.click(filter.getByRole("button", { name: "All (12)" }));
  await waitFor(() => expect(numbers()).toHaveLength(12));
  expect(router.state.location.search.mark).toBeUndefined();
  cleanup();

  // Aus der Adresse: Filter und Größe stehen schon beim ersten Anzeigen.
  server({ versions: { set1: candidates(marks) } });
  renderApp(`${PATH}?mark=favorite&size=l`);
  await screen.findByRole("list", { name: "Candidates" });
  expect(numbers()).toEqual([2, 6]);
  expect(screen.getByRole("button", { name: "Favorites (2)" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  expect(screen.getByRole("list", { name: "Candidates" }).className).toContain("minmax(16rem,1fr)");
  // Ein ungültiger Wert in der Adresse fällt weg, statt die Seite zu brechen.
  cleanup();
  server({ versions: { set1: candidates(marks) } });
  renderApp(`${PATH}?mark=bogus&size=xl&c=abc`);
  await screen.findByRole("list", { name: "Candidates" });
  expect(numbers()).toHaveLength(12);
});

test("ein Filter ohne Treffer bietet „Show all“ an", async () => {
  const { router } = await openHeader(`${PATH}?mark=rejected`);
  expect(await screen.findByText("No candidates with this mark")).toBeTruthy();
  expect(screen.queryByRole("list", { name: "Candidates" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show all" }));
  await screen.findByRole("list", { name: "Candidates" });
  expect(router.state.location.search.mark).toBeUndefined();
});

test("Kachelgröße wählbar: klein, mittel, groß; ersetzt den Eintrag im Verlauf", async () => {
  const { router } = await open();
  const sizes = within(screen.getByRole("group", { name: "Tile size" }));
  const grid = () => screen.getByRole("list", { name: "Candidates" });
  expect(sizes.getByRole("button", { name: "Medium tiles" }).getAttribute("aria-pressed")).toBe(
    "true",
  );

  fireEvent.click(sizes.getByRole("button", { name: "Small tiles" }));
  await waitFor(() => expect(grid().className).toContain("minmax(8.5rem,1fr)"));
  expect(router.state.location.search).toMatchObject({ size: "s" });
  fireEvent.click(sizes.getByRole("button", { name: "Large tiles" }));
  await waitFor(() => expect(grid().className).toContain("minmax(16rem,1fr)"));
  fireEvent.click(sizes.getByRole("button", { name: "Medium tiles" }));
  await waitFor(() => expect(grid().className).toContain("minmax(11rem,1fr)"));
  // Der Standard steht nicht in der Adresse, und die Größe ist kein Schritt für die Zurück-Taste.
  expect(router.state.location.search.size).toBeUndefined();
  expect(router.history.length).toBe(1);
});

test("bis 6 Kacheln teilen sie sich die Breite und die Wahl der Größe entfällt; das gilt auch, wenn ein Filter so weit einschränkt", async () => {
  await open(`${PATH}?mark=favorite&size=s`, {
    versions: { set1: candidates({ 3: { mark: "favorite" }, 7: { mark: "favorite" } }) },
  });
  const grid = screen.getByRole("list", { name: "Candidates" });
  expect(grid.className).toContain("auto-fit");
  expect(screen.queryByRole("group", { name: "Tile size" })).toBeNull();
});

test("Stern und ✕ auf der Kachel: Ein Klick markiert, noch einer nimmt es zurück; der Cursor geht mit, die Einzelansicht bleibt zu", async () => {
  const { calls: all, router } = await open();
  const star = () => within(tile(4)).getByRole("button", { name: "Mark candidate 4 as favorite" });
  const reject = () => within(tile(4)).getByRole("button", { name: "Reject candidate 4" });
  expect(star().getAttribute("aria-pressed")).toBe("false");

  fireEvent.click(star());
  await waitFor(() => expect(star().getAttribute("aria-pressed")).toBe("true"));
  expect(highlighted()).toBe("4");
  expect(router.state.location.search.c).toBeUndefined();
  fireEvent.click(reject());
  await waitFor(() => expect(reject().getAttribute("aria-pressed")).toBe("true"));
  expect(star().getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(reject());
  await waitFor(() => expect(reject().getAttribute("aria-pressed")).toBe("false"));
  await waitFor(() =>
    expect(
      all
        .filter((c) => c.route === "PATCH /candidate-sets/set1/candidates")
        .map((c) => (c.body as { mark: string }).mark),
    ).toEqual(["favorite", "rejected", "none"]),
  );
});

test("Tastatur im Raster: Pfeile bewegen die Hervorhebung, Enter öffnet, Esc führt zurück zur selben Kachel", async () => {
  const { router } = await open();
  expect(highlighted()).toBe("1");

  expect(key("ArrowRight")).toBe(false); // behandelt: kein Scrollen der Seite
  key("ArrowRight");
  key("ArrowRight");
  expect(highlighted()).toBe("4");
  expect(announced()).toBe("Candidate 4");
  key("ArrowLeft");
  expect(highlighted()).toBe("3");
  // Am Rand bleibt sie stehen.
  for (let i = 0; i < 5; i++) key("ArrowLeft");
  expect(highlighted()).toBe("1");
  for (let i = 0; i < 15; i++) key("ArrowRight");
  expect(highlighted()).toBe("12");
  for (let i = 0; i < 6; i++) key("ArrowLeft");
  expect(highlighted()).toBe("6");

  // Enter öffnet die Einzelansicht des hervorgehobenen Kandidaten (ein Schritt für die Zurück-Taste) …
  expect(key("Enter")).toBe(false);
  await screen.findByRole("heading", { name: "Candidate 6 of 12", level: 2 });
  expect(router.state.location.search).toMatchObject({ c: 6 });
  expect(router.history.length).toBe(2);
  expect(screen.queryByRole("list", { name: "Candidates" })).toBeNull();
  // … Esc führt zurück ins Raster, auf die Kachel, die zuletzt zu sehen war.
  key("Escape");
  await screen.findByRole("list", { name: "Candidates" });
  expect(router.state.location.search.c).toBeUndefined();
  expect(highlighted()).toBe("6");
});

const heading = (n: number) =>
  screen.findByRole("heading", { name: `Candidate ${n} of 12`, level: 2 });

test("Fokus: Enter in die Einzelansicht setzt ihn auf die Überschrift und sagt den Wechsel an", async () => {
  await open();
  key("ArrowRight");
  key("ArrowRight"); // 3
  expect(announced()).toBe("Candidate 3");

  key("Enter");
  const title = await heading(3);
  // Die Kachel mit dem Fokus ist verschwunden: Er liegt auf der Überschrift, die Tab-Reihenfolge bleibt unberührt.
  await waitFor(() => expect(document.activeElement).toBe(title));
  expect(title.getAttribute("tabindex")).toBe("-1");
  expect(announced()).toBe("Candidate 3 of 12");
  // Von dort geht es mit den Tasten weiter: Pfeile blättern, Esc führt zurück.
  key("ArrowRight");
  await heading(4);
  key("Escape");
  await screen.findByRole("list", { name: "Candidates" });
});

test("Fokus: auch ein Klick auf die Kachel setzt ihn auf die Überschrift; Blättern lässt ihn, wo er ist", async () => {
  await open();
  fireEvent.click(tileLink(5));
  const title = await heading(5);
  await waitFor(() => expect(document.activeElement).toBe(title));

  // Die Schaltfläche „nächster Kandidat“ behält den Fokus, wenn sie ihn hat; die Überschrift holt ihn nicht zurück.
  const next = screen.getByRole("link", { name: "Next candidate" });
  act(() => next.focus());
  fireEvent.click(next);
  await heading(6);
  expect(document.activeElement).toBe(screen.getByRole("link", { name: "Next candidate" }));
});

test("Fokus: Wer die Adresse öffnet, bekommt keinen gesetzt, weder im Raster noch in der Einzelansicht", async () => {
  await open();
  expect(document.activeElement).toBe(document.body);
  cleanup();
  await openSingle(5);
  expect(document.activeElement).toBe(document.body);
});

test("Fokus: Esc zurück ins Raster fokussiert die hervorgehobene Kachel, auch nach dem Blättern", async () => {
  await open();
  for (let i = 0; i < 5; i++) key("ArrowRight"); // 6
  key("Enter");
  await heading(6);
  key("ArrowRight");
  await heading(7);

  key("Escape");
  await screen.findByRole("list", { name: "Candidates" });
  expect(highlighted()).toBe("7");
  await waitFor(() => expect(document.activeElement).toBe(tileLink(7)));
  // Von dort geht es weiter: Der Fokus folgt der Hervorhebung wie bei jedem Wechsel im Raster.
  key("ArrowLeft");
  expect(document.activeElement).toBe(tileLink(6));
});

test("Fokus: die Schaltfläche „Back to overview“ und die Zurück-Taste des Browsers fokussieren die Kachel ebenso", async () => {
  const { router } = await open();
  key("ArrowRight"); // 2
  key("Enter");
  await heading(2);
  fireEvent.click(screen.getByRole("button", { name: "Back to overview" }));
  await screen.findByRole("list", { name: "Candidates" });
  await waitFor(() => expect(document.activeElement).toBe(tileLink(2)));

  // Ein Kandidat per Klick geöffnet, dann die Zurück-Taste des Browsers.
  act(() => (document.activeElement as HTMLElement).blur());
  fireEvent.click(tileLink(4));
  await heading(4);
  act(() => router.history.back());
  await screen.findByRole("list", { name: "Candidates" });
  await waitFor(() => expect(document.activeElement).toBe(tileLink(4)));
});

test("Fokus: Wer mit Fokus in einer Kachel markiert und sie damit aus dem Filter „Open“ fällt, bekommt die nächste fokussiert", async () => {
  await open(`${PATH}?mark=none`);
  act(() => tileLink(1).focus());
  expect(highlighted()).toBe("1");

  press(tileLink(1), { key: "f" }); // 1 fällt aus dem Filter, die Hervorhebung rückt auf 2
  await waitFor(() => expect(numbers()).not.toContain(1));
  expect(highlighted()).toBe("2");
  expect(document.activeElement).toBe(tileLink(2));
  // Auch ein verworfener Kandidat und der letzte der Liste: Der Fokus geht zum Vorgänger.
  press(tileLink(2), { key: "x" });
  await waitFor(() => expect(numbers()).not.toContain(2));
  expect(document.activeElement).toBe(tileLink(3));
  act(() => tileLink(12).focus());
  press(tileLink(12), { key: "f" });
  await waitFor(() => expect(numbers()).not.toContain(12));
  expect(highlighted()).toBe("11");
  expect(document.activeElement).toBe(tileLink(11));
  // Ohne weiteres Zutun bleibt es dabei: Die Kürzel wirken weiter auf die neue Kachel.
  press(tileLink(11), { key: "f" });
  await waitFor(() => expect(numbers()).not.toContain(11));
  expect(document.activeElement).toBe(tileLink(10));
});

test("Fokus: Liegt er nicht im Raster, holt ihn das Markieren auch nicht dorthin", async () => {
  await open(`${PATH}?mark=none`);
  const filter = screen.getByRole("button", { name: "Open (12)" });
  act(() => filter.focus());

  press(filter, { key: "f" }); // wirkt auf die hervorgehobene Kachel 1, die aus dem Filter fällt
  await waitFor(() => expect(numbers()).not.toContain(1));
  expect(highlighted()).toBe("2");
  expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Open \(/ }));
  // Auch die Pfeile ziehen den Fokus nicht ins Raster, solange er außerhalb liegt.
  key("ArrowRight");
  expect(highlighted()).toBe("3");
  expect(document.activeElement).not.toBe(tileLink(3));
});

test("Enter und Esc häufen keine Einträge im Verlauf an: Esc geht einen Schritt zurück", async () => {
  const { router } = await open();
  for (let round = 0; round < 3; round++) {
    key("Enter");
    await screen.findByRole("heading", { name: "Candidate 1 of 12", level: 2 });
    expect(router.history.length).toBe(2); // das Raster und die Einzelansicht
    key("Escape");
    await screen.findByRole("list", { name: "Candidates" });
    expect(router.state.location.search.c).toBeUndefined();
  }
  // Auch die Schaltfläche „Back to overview“ geht zurück.
  fireEvent.click(screen.getAllByRole("link", { name: "Candidate 1" })[0] as HTMLElement);
  await screen.findByRole("heading", { name: "Candidate 1 of 12", level: 2 });
  fireEvent.click(screen.getByRole("button", { name: "Back to overview" }));
  await screen.findByRole("list", { name: "Candidates" });
  expect(router.history.length).toBe(2);
  expect(router.state.location.search.c).toBeUndefined();
});

test("Tastatur in der Einzelansicht: Pfeile blättern und ersetzen den Verlaufseintrag; Esc geht zurück", async () => {
  const { router } = await openSingle(5);
  const title = (n: number) =>
    screen.findByRole("heading", { name: `Candidate ${n} of 12`, level: 2 });

  key("ArrowRight");
  await title(6);
  key("ArrowRight");
  await title(7);
  key("ArrowLeft");
  await title(6);
  expect(router.state.location.search).toMatchObject({ c: 6 });
  expect(announced()).toBe("Candidate 6 of 12");
  // Blättern ist kein neuer Schritt: Der Verlauf hat nur den einen Eintrag.
  expect(router.history.length).toBe(1);
  // Die Zurück-Schaltfläche und die Pfeile haben dieselben Ziele.
  expect(screen.getByRole("link", { name: "Previous candidate" }).getAttribute("href")).toBe(
    `${PATH}?c=5`,
  );
  expect(screen.getByRole("link", { name: "Next candidate" }).getAttribute("href")).toBe(
    `${PATH}?c=7`,
  );

  key("Escape");
  await screen.findByRole("list", { name: "Candidates" });
  expect(highlighted()).toBe("6");
  expect(router.state.location.search.c).toBeUndefined();
});

test("ohne vorigen oder nächsten Kandidaten sind die Schaltflächen gesperrt, die Pfeile tun nichts", async () => {
  const { router } = await openSingle(1);
  expect(
    (screen.getByRole("button", { name: "Previous candidate" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  key("ArrowLeft");
  await settled();
  expect(router.state.location.search).toMatchObject({ c: 1 });
  cleanup();

  const last = await openSingle(12);
  expect(
    (screen.getByRole("button", { name: "Next candidate" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  key("ArrowRight");
  await settled();
  expect(last.router.state.location.search).toMatchObject({ c: 12 });
});

test("f markiert den hervorgehobenen Kandidaten sofort, dieselbe Taste noch einmal nimmt es zurück; x verwirft", async () => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { calls } = await open(PATH, { marksBlocked: gate });
  const label = (n: number) => tileLink(n).getAttribute("aria-label");

  key("ArrowRight"); // Kandidat 2
  key("f");
  // Sofort, noch bevor der Server antwortet (er wartet auf `gate`).
  await waitFor(() => expect(label(2)).toBe("Candidate 2, Favorite"));
  expect(screen.getByText("11 open · 1 favorited · 0 rejected")).toBeTruthy();
  expect(announced()).toBe("Candidate 2: favorite");
  await waitFor(() => expect(patches(calls)).toHaveLength(1));
  expect(patches(calls)[0]?.body).toEqual({ ids: ["set1-v2"], mark: "favorite" });

  // Dieselbe Taste noch einmal nimmt die Markierung zurück.
  key("f");
  await waitFor(() => expect(label(2)).toBe("Candidate 2"));
  expect(announced()).toBe("Candidate 2: no mark");
  key("x");
  await waitFor(() => expect(label(2)).toBe("Candidate 2, Rejected"));
  expect(screen.getByText("11 open · 0 favorited · 1 rejected")).toBeTruthy();
  key("f"); // von verworfen direkt zu Favorit
  await waitFor(() => expect(label(2)).toBe("Candidate 2, Favorite"));
  // Die Anfragen laufen nacheinander: Solange die erste beim Server liegt, warten die anderen.
  await settled();
  expect(patches(calls)).toHaveLength(1);

  release();
  // Die Anfragen laufen nacheinander, in der Reihenfolge der Tasten.
  await waitFor(() => expect(patches(calls)).toHaveLength(4));
  expect(patches(calls).map((c) => (c.body as { mark: string }).mark)).toEqual([
    "favorite",
    "none",
    "rejected",
    "favorite",
  ]);
  await settled();
  expect(label(2)).toBe("Candidate 2, Favorite");
});

test("Markierungen frischen den Eingang auf: Die Zähler der Seitenleiste fragen danach neu", async () => {
  const { calls } = await open(PATH);
  const counts = () => calls.filter((c) => c.route === "GET /inbox/counts").length;
  await waitFor(() => expect(counts()).toBeGreaterThan(0));
  const before = counts();

  key("f");

  await waitFor(() => expect(patches(calls)).toHaveLength(1));
  await waitFor(() => expect(counts()).toBe(before + 1));
});

test("eine Markierung, die der Server ablehnt, wird zurückgenommen und der Fehler gemeldet", async () => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const failing = ["PATCH /candidate-sets/set1/candidates"];
  const { calls } = await open(PATH, {
    versions: { set1: candidates({ 1: { mark: "rejected" } }) },
    failing,
    marksBlocked: gate,
  });
  const label = () => tileLink(1).getAttribute("aria-label");
  expect(label()).toBe("Candidate 1, Rejected");
  // Auch das Neuladen scheitert: Die Rücknahme darf nicht auf den Server warten.
  failing.push("GET /candidate-sets/set1");

  key("f");
  // Zunächst steht die neue Markierung da, während der Server noch überlegt …
  await waitFor(() => expect(label()).toBe("Candidate 1, Favorite"));
  expect(screen.getByText("11 open · 1 favorited · 0 rejected")).toBeTruthy();
  release();
  // … dann lehnt er ab: zurück auf den früheren Stand (verworfen), mit Meldung; die Liste lädt neu.
  const alert = await screen.findByRole("alert");
  expect(within(alert).getByText("Internal server error")).toBeTruthy();
  await waitFor(() => expect(label()).toBe("Candidate 1, Rejected"));
  expect(screen.getByText("11 open · 0 favorited · 1 rejected")).toBeTruthy();
  await waitFor(() =>
    expect(calls.filter((c) => c.route === "GET /candidate-sets/set1").length).toBeGreaterThan(1),
  );
  // Die Ansicht bleibt mit dem letzten Stand stehen, obwohl das Neuladen scheiterte.
  expect(label()).toBe("Candidate 1, Rejected");
});

test("zwei Markierungen am selben Kandidaten, die beide scheitern: Die Kachel zeigt den bestätigten Stand, nicht die erste", async () => {
  const held = gate();
  const { calls } = await open(PATH, { marksBlocked: held.promise, marksFail: () => true });
  const label = () => tileLink(1).getAttribute("aria-label");

  key("f");
  await waitFor(() => expect(label()).toBe("Candidate 1, Favorite"));
  key("x");
  await waitFor(() => expect(label()).toBe("Candidate 1, Rejected"));
  held.release();
  // Beide lehnt der Server ab: Weder „Favorit“ (die erste) noch „verworfen“ (die zweite) war bestätigt.
  await waitFor(() => expect(label()).toBe("Candidate 1"));
  await waitFor(() => expect(failureItems()).toHaveLength(2)); // beide Fehler stehen da, nicht nur der letzte
  expect(screen.getByText("12 open · 0 favorited · 0 rejected")).toBeTruthy();
  // Der Server hat nichts gespeichert: Auch das Neuladen am Ende zeigt „keine Markierung“.
  await waitFor(() => expect(calls.filter((c) => c.route === LIST).length).toBeGreaterThan(1));
  expect(label()).toBe("Candidate 1");
  expect(patches(calls).map((c) => (c.body as { mark: string }).mark)).toEqual([
    "favorite",
    "rejected",
  ]);
});

test("scheitert nur die erste von zwei Markierungen, bleibt die zweite stehen und der Fehler der ersten wird gemeldet", async () => {
  const held = gate();
  const { calls } = await open(PATH, {
    marksBlocked: held.promise,
    marksFail: (body) => body.mark === "favorite",
  });
  const label = () => tileLink(1).getAttribute("aria-label");

  key("f"); // scheitert
  await waitFor(() => expect(label()).toBe("Candidate 1, Favorite"));
  key("x"); // gelingt
  await waitFor(() => expect(label()).toBe("Candidate 1, Rejected"));
  held.release();
  await screen.findByRole("alert");
  await waitFor(() => expect(patches(calls)).toHaveLength(2));
  await settled();
  // Zu sehen bleibt, was der Server bestätigt hat, ohne zwischendurch zur ersten zurückzufallen.
  expect(label()).toBe("Candidate 1, Rejected");
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(failuresText()).toContain("Could not save the mark of candidate 1.");
  expect(screen.getByText("11 open · 0 favorited · 1 rejected")).toBeTruthy();
});

test("f, →, f: Scheitert die erste Markierung und gelingt die zweite, steht der Fehler der ersten trotzdem da", async () => {
  const { calls } = await open(PATH, { marksFail: (body) => body.ids.includes("set1-v1") });

  key("f"); // Kandidat 1: scheitert
  key("ArrowRight");
  key("f"); // Kandidat 2: gelingt
  await waitFor(() => expect(patches(calls)).toHaveLength(2));
  const alert = await screen.findByRole("alert");
  expect(within(alert).getByText("Internal server error")).toBeTruthy();
  expect(alert.textContent).toContain("Could not save the mark of candidate 1.");
  // Kandidat 1 ist zurück auf „keine Markierung“, Kandidat 2 bestätigt; die Meldung bleibt auch nach dem Erfolg stehen.
  await waitFor(() => expect(tileLink(1).getAttribute("aria-label")).toBe("Candidate 1"));
  await waitFor(() => expect(tileLink(2).getAttribute("aria-label")).toBe("Candidate 2, Favorite"));
  await settled();
  expect(screen.getByRole("alert")).toBeTruthy();

  // Ausblenden räumt auf; eine spätere Meldung kommt wieder.
  fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByRole("alert")).toBeNull();
  key("ArrowLeft");
  key("f");
  await screen.findByRole("alert");
  expect(failuresText()).toContain("candidate 1.");
  expect(failureItems()).toHaveLength(1);
});

test("die Meldungen abgelehnter Markierungen sind auch auf Deutsch da und nennen mehrere Nummern", async () => {
  const held = gate();
  await open(PATH, {
    marksBlocked: held.promise,
    marksFail: (body) => body.ids.includes("set1-v1") || body.ids.includes("set1-v2"),
  });
  await i18n.changeLanguage("de");
  try {
    key("f");
    key("ArrowRight");
    key("x");
    held.release();
    const alert = await screen.findByRole("alert");
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Kandidat 2"));
    expect(alert.textContent).toContain(
      "Die Markierung von Kandidat 1 konnte nicht gespeichert werden.",
    );
    expect(alert.textContent).toContain("Interner Fehler auf dem Server");
    expect(within(alert).getByRole("button", { name: "Ausblenden" })).toBeTruthy();
  } finally {
    await i18n.changeLanguage("en");
  }
});

test("die Liste lädt erst nach der letzten Markierung neu, auch wenn eine scheiterte, nicht dazwischen", async () => {
  const held = gate();
  const { calls } = await open(PATH, {
    marksBlocked: held.promise,
    marksFail: (body) => body.ids.includes("set1-v1"),
  });
  const before = calls.length;

  key("f"); // scheitert
  key("ArrowRight");
  key("f"); // gelingt, wartet hinter der ersten
  key("ArrowRight");
  key("x"); // gelingt, wartet hinter der zweiten
  held.release();
  await waitFor(() => expect(patches(calls)).toHaveLength(3));
  await waitFor(() => expect(calls.slice(before).some((c) => c.route === LIST)).toBe(true));
  await settled();
  const routes = calls.slice(before).map((c) => c.route);
  // Alle drei Anfragen gehen vor dem Nachladen hinaus: Es kommt mit dem Stand von nach der letzten zurück.
  expect(routes.indexOf(LIST)).toBeGreaterThan(routes.lastIndexOf(PATCH));
  expect(tileLink(2).getAttribute("aria-label")).toBe("Candidate 2, Favorite");
  expect(tileLink(3).getAttribute("aria-label")).toBe("Candidate 3, Rejected");
  expect(tileLink(1).getAttribute("aria-label")).toBe("Candidate 1");
});

test("solange Markierungen unterwegs sind, lädt die Liste auch beim Fokuswechsel nicht neu; danach einmal", async () => {
  const held = gate();
  const { calls } = await open(PATH, { marksBlocked: held.promise });
  const lists = () => calls.filter((c) => c.route === LIST).length;
  const refocus = () =>
    act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  try {
    // Zur Kontrolle: Ohne Markierung unterwegs fragt der Fokuswechsel nach.
    const start = lists();
    await refocus();
    await waitFor(() => expect(lists()).toBe(start + 1));

    key("f");
    await waitFor(() => expect(patches(calls)).toHaveLength(1));
    const during = lists();
    await refocus();
    expect(lists()).toBe(during);
    expect(tileLink(1).getAttribute("aria-label")).toBe("Candidate 1, Favorite");

    held.release();
    await waitFor(() => expect(lists()).toBe(during + 1)); // das Nachladen nach der letzten Markierung
    expect(tileLink(1).getAttribute("aria-label")).toBe("Candidate 1, Favorite");
  } finally {
    focusManager.setFocused(undefined);
  }
});

test("im Filter „Open“ bleibt der Cursor beim richtigen Kandidaten, wenn eine frühere Markierung scheitert und er zurückkommt", async () => {
  const held = gate();
  const { calls } = await open(`${PATH}?mark=none`, {
    marksBlocked: held.promise,
    marksFail: (body) => body.ids.includes("set1-v1"),
  });
  expect(highlighted()).toBe("1");

  key("f"); // Kandidat 1 fällt aus dem Filter, die Hervorhebung rückt auf 2
  await waitFor(() => expect(highlighted()).toBe("2"));
  key("f"); // Kandidat 2: gelingt, die Hervorhebung rückt auf 3
  await waitFor(() => expect(highlighted()).toBe("3"));
  held.release();

  // Der Server lehnt die Markierung von 1 ab: Er kehrt in den Filter zurück, die Hervorhebung bleibt bei 3.
  await waitFor(() => expect(numbers()).toContain(1));
  await settled();
  expect(numbers()).not.toContain(2);
  expect(highlighted()).toBe("3");
  key("f");
  await waitFor(() => expect(patches(calls)).toHaveLength(3));
  expect(patches(calls)[2]?.body).toEqual({ ids: ["set1-v3"], mark: "favorite" });
});

test("im Filter „Open“ verschwindet der markierte Kandidat, und die Hervorhebung rückt zum nächsten vor", async () => {
  const { router } = await open(`${PATH}?mark=none`);
  expect(numbers()).toHaveLength(12);
  key("ArrowRight"); // 2
  key("f");
  await waitFor(() => expect(numbers()).toEqual([1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]));
  expect(highlighted()).toBe("3");
  key("x");
  await waitFor(() => expect(numbers()).toEqual([1, 4, 5, 6, 7, 8, 9, 10, 11, 12]));
  expect(highlighted()).toBe("4");
  // Von der Hervorhebung aus geht es weiter und zurück, auch über die Lücke hinweg.
  key("ArrowLeft");
  expect(highlighted()).toBe("1");
  key("Enter");
  await screen.findByRole("heading", { name: "Candidate 1 of 12", level: 2 });
  expect(router.state.location.search).toMatchObject({ mark: "none", c: 1 });
  // Die Pfeile der Einzelansicht überspringen, was der Filter nicht trifft.
  key("ArrowRight");
  await screen.findByRole("heading", { name: "Candidate 4 of 12", level: 2 });
});

test("Einzelansicht: Bild, Seed, Prompt, Kommentare und Markierungen; kein Status", async () => {
  const { calls } = await openSingle(5, {
    versions: { set1: candidates({ 5: { mark: "favorite" } }) },
  });

  // Das Bild über den Viewer der Detailseite (ImageDisplay): die Bühne nimmt nicht von selbst den Fokus.
  const stage = await screen.findByRole("application", { name: "Image view: Anchor Run" });
  expect(document.activeElement).not.toBe(stage);
  expect(screen.getByText("1005")).toBeTruthy(); // Seed
  expect(screen.getByText("Seed")).toBeTruthy();
  expect(screen.getByText("anchor variante 5")).toBeTruthy(); // Prompt
  expect(screen.getByRole("region", { name: "Metadata" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Comments" })).toBeTruthy();
  // Die Datei kommt aus den Versions-Routen des Sets.
  await waitFor(() =>
    expect(calls.some((c) => c.route === "GET /assets/set1/versions/5/renditions")).toBe(true),
  );
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Reject" })?.getAttribute("aria-keyshortcuts")).toBe(
    "x",
  );

  // Favorit und Verwerfen als Schalter mit aria-pressed.
  expect(pressed("Favorite")).toBe("true");
  expect(pressed("Reject")).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "Reject" }));
  await waitFor(() => expect(pressed("Reject")).toBe("true"));
  expect(pressed("Favorite")).toBe("false");
  await waitFor(() => expect(patches(calls)).toHaveLength(1));
  expect(patches(calls)[0]?.body).toEqual({ ids: ["set1-v5"], mark: "rejected" });
  fireEvent.click(screen.getByRole("button", { name: "Reject" })); // noch einmal: zurück
  await waitFor(() => expect(pressed("Reject")).toBe("false"));
  fireEvent.click(screen.getByRole("button", { name: "Favorite" }));
  await waitFor(() => expect(pressed("Favorite")).toBe("true"));
});

test("Einzelansicht: f und x wirken auf den gezeigten Kandidaten, dieselbe Taste noch einmal nimmt die Markierung zurück", async () => {
  await openSingle(5);
  await screen.findByRole("application", { name: "Image view: Anchor Run" });

  key("f");
  await waitFor(() => expect(pressed("Favorite")).toBe("true"));
  key("x");
  await waitFor(() => expect(pressed("Reject")).toBe("true"));
  expect(pressed("Favorite")).toBe("false");
  key("x");
  await waitFor(() => expect(pressed("Reject")).toBe("false"));
  expect(announced()).toBe("Candidate 5: no mark");
});

test("Einzelansicht mit Filter: Der gezeigte Kandidat bleibt auch ohne Treffer stehen, die Pfeile gehen von ihm aus", async () => {
  server({
    versions: {
      set1: candidates({
        2: { mark: "favorite" },
        7: { mark: "favorite" },
        9: { mark: "favorite" },
      }),
    },
  });
  renderApp(`${PATH}?c=5&mark=favorite`);
  await screen.findByRole("heading", { name: "Candidate 5 of 12", level: 2 });
  // 5 steht nicht im Filter, wird aber gezeigt; die Nachbarn sind die Favoriten davor und danach.
  expect(query(screen.getByRole("link", { name: "Previous candidate" }))).toEqual({
    c: "2",
    mark: "favorite",
  });
  expect(query(screen.getByRole("link", { name: "Next candidate" }))).toEqual({
    c: "7",
    mark: "favorite",
  });
  key("ArrowRight");
  await screen.findByRole("heading", { name: "Candidate 7 of 12", level: 2 });
  // Verworfen markiert, trifft er den Filter nicht mehr, bleibt aber stehen.
  key("x");
  await waitFor(() => expect(pressed("Reject")).toBe("true"));
  expect(screen.getByRole("heading", { name: "Candidate 7 of 12", level: 2 })).toBeTruthy();
  key("ArrowRight");
  await screen.findByRole("heading", { name: "Candidate 9 of 12", level: 2 });
  key("Escape");
  await screen.findByRole("list", { name: "Candidates" });
  expect(numbers()).toEqual([2, 9]);
  expect(highlighted()).toBe("9");
});

test("Einzelansicht eines übernommenen Kandidaten: Link zum Ziel statt Auswahl", async () => {
  await openSingle(4, {
    versions: {
      set1: candidates({ 4: { promoted: { ...PROMOTED, ref: "space-boys/anchor-4" } } }),
    },
  });
  const link = screen.getByRole("link", { name: "space-boys/anchor-4" });
  expect(link.getAttribute("href")).toBe("/p/space-boys/a/anchor-4");
  expect(screen.getByText("Promoted to")).toBeTruthy();
  expect(screen.queryByRole("checkbox", { name: "Select for promotion" })).toBeNull();
  // Space wählt nichts aus.
  key(" ");
  expect(decisionBar().queryByText(/ selected/)).toBeNull();
});

test("Einzelansicht eines Kandidaten, den es nicht gibt: Hinweis und Weg zurück", async () => {
  const { router } = await openHeader(`${PATH}?c=99`);
  expect(await screen.findByText("Candidate 99 does not exist")).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: "Back to overview" }));
  await screen.findByRole("list", { name: "Candidates" });
  expect(router.state.location.search.c).toBeUndefined();
});

test("Kommentare an Kandidaten: ein neuer Kommentar gehört zur Nummer des Kandidaten", async () => {
  const { calls } = await openSingle(7);
  const comments = within(await screen.findByRole("region", { name: "Comments" }));
  await waitFor(() => expect(comments.queryByRole("status")).toBeNull());
  expect(comments.getByText("No comments on version 7 yet.")).toBeTruthy();

  fireEvent.click(comments.getByRole("button", { name: /Write a comment/ }));
  fireEvent.change(comments.getByRole("combobox", { name: "New comment" }), {
    target: { value: "Die Ankerkette ist zu dünn" },
  });
  fireEvent.click(comments.getByRole("button", { name: "Comment" }));
  await comments.findByText("Die Ankerkette ist zu dünn");
  const created = calls.find((c) => c.route === "POST /assets/set1/comments");
  expect(created?.body).toMatchObject({ body: "Die Ankerkette ist zu dünn", version: 7 });
});

test("Kommentare an Kandidaten: Erledigen ohne Auswahl „Fixed in“, auch wenn spätere Kandidaten da sind", async () => {
  const { calls } = await openSingle(5, {
    comments: [comment("set1", "cs1", { version: 5, body: "Die Ankerkette ist zu dünn" })],
  });
  const comments = within(await screen.findByRole("region", { name: "Comments" }));
  await comments.findByText("Die Ankerkette ist zu dünn");

  // Kandidaten 6–12 kommen nach dem fünften, sind aber keine Fassungen, die ihn beheben: ein Tipp erledigt.
  fireEvent.click(comments.getByRole("button", { name: "Resolve" }));
  await waitFor(() => expect(comments.queryByText("Die Ankerkette ist zu dünn")).toBeNull());
  expect(comments.queryByLabelText("Fixed in")).toBeNull();
  expect(calls.filter((c) => c.route === "POST /comments/cs1/resolve").map((c) => c.body)).toEqual([
    {},
  ]);
});

test("Auswahl mit der Leertaste: über Filter und Ansichten hinweg, nur noch nicht übernommene, in Reihenfolge der Auswahl", async () => {
  await open(PATH, { versions: { set1: candidates({ 2: { promoted: PROMOTED } }) } });
  expect(decisionBar().queryByText(/ selected/)).toBeNull();

  expect(key(" ")).toBe(false); // behandelt: die Seite scrollt nicht
  expect(selectBox(1).checked).toBe(true);
  const bar = decisionBar();
  expect(bar.getByText("1 selected · #1")).toBeTruthy();
  key("ArrowRight"); // 2: übernommen, nicht wählbar
  key(" ");
  expect(selectBox(2).checked).toBe(false);
  key("ArrowRight");
  key("ArrowRight"); // 4
  key(" ");
  expect(bar.getByText("2 selected · #1 · #4")).toBeTruthy();
  key(" "); // noch einmal: abwählen
  expect(selectBox(4).checked).toBe(false);
  expect(bar.getByText("1 selected · #1")).toBeTruthy();

  // Die Auswahl bleibt über Einzelansicht und Filter hinweg.
  key("Enter");
  await screen.findByRole("heading", { name: "Candidate 4 of 12", level: 2 });
  key("ArrowLeft"); // 3
  await screen.findByRole("heading", { name: "Candidate 3 of 12", level: 2 });
  expect(screen.getByRole("checkbox", { name: "Select for promotion" })).toHaveProperty(
    "checked",
    false,
  );
  key(" ");
  expect(screen.getByRole("checkbox", { name: "Select for promotion" })).toHaveProperty(
    "checked",
    true,
  );
  key("Escape");
  await screen.findByRole("list", { name: "Candidate" + "s" });
  expect(selectBox(1).checked).toBe(true);
  expect(selectBox(3).checked).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Open (12)" }));
  await waitFor(() => expect(numbers()).toHaveLength(12));
  expect(selectBox(3).checked).toBe(true);

  // Mit der Maus: Kästchen der Kachel; „Auswahl aufheben“ räumt auf.
  fireEvent.click(selectBox(5));
  expect(decisionBar().getByText("3 selected · #1 · #3 · #5")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
  expect(decisionBar().queryByText(/ selected/)).toBeNull();
  expect(selectBox(1).checked).toBe(false);
});

test("Auswahl und Cursor gehören zu einem Set: Beim Wechsel zu einem anderen Set beginnen beide neu", async () => {
  const other = hit("space-boys", "Wing Run", {
    id: "set2",
    kind: "candidate_set",
    currentVersion: 3,
  });
  const { router } = await open(PATH, {
    assets: [SET, other],
    versions: { set1: candidates(), set2: [1, 2, 3].map((n) => candidate("set2", n)) },
  });
  const go = (set: string) =>
    act(() =>
      router.navigate({ to: "/p/$project/sets/$set", params: { project: "space-boys", set } }),
    );
  // Beide Sets sind geladen, ein Wechsel kommt also ohne Ladezustand aus, in dem die Ansicht ohnehin neu begänne.
  await go("wing-run");
  await waitFor(() => expect(numbers()).toEqual([1, 2, 3]));
  await go("anchor-run");
  await waitFor(() => expect(numbers()).toHaveLength(12));
  key("ArrowRight");
  key("ArrowRight"); // 3
  key(" ");
  expect(selectBox(3).checked).toBe(true);

  await go("wing-run");
  await screen.findByRole("heading", { name: "Wing Run", level: 1 });
  await waitFor(() => expect(numbers()).toEqual([1, 2, 3]));
  expect(decisionBar().queryByText(/ selected/)).toBeNull();
  expect(selectBox(3).checked).toBe(false);
  expect(highlighted()).toBe("1");
});

test("Fokus in einer Kachel macht sie zum Cursor; Enter auf dem Link und Leertaste auf dem Kästchen gehören dem Element", async () => {
  await open();
  const link = tileLink(5);
  fireEvent.focus(link);
  expect(highlighted()).toBe("5");
  // Enter auf einem Link löst ihn aus (nativ): das Kürzel greift nicht ein.
  expect(press(link, { key: "Enter" })).toBe(true);
  // Die Leertaste schaltet ein Link nicht: Dort bleibt sie das Kürzel und wählt die Kachel des Fokus.
  expect(press(link, { key: " " })).toBe(false);
  expect(selectBox(5).checked).toBe(true);
  // Auf dem Kästchen schaltet sie das Kästchen selbst.
  const box = selectBox(6);
  fireEvent.focus(box);
  expect(highlighted()).toBe("6");
  expect(press(box, { key: " " })).toBe(true);
  // Pfeile gelten weiter, und der Fokus im Raster folgt der Hervorhebung.
  act(() => link.focus());
  expect(highlighted()).toBe("5");
  press(link, { key: "ArrowRight" });
  expect(highlighted()).toBe("6");
  expect(document.activeElement).toBe(tileLink(6));
});

test("in Eingabefeldern und Dialogen lösen die Tasten nichts aus", async () => {
  const { calls } = await openSingle(5);
  const comments = within(await screen.findByRole("region", { name: "Comments" }));
  // `c` öffnet den Editor (die Kürzel der Kommentare gelten hier mit); Tippen darin markiert nichts.
  key("c");
  const editor = await comments.findByRole("combobox", { name: "New comment" });
  for (const name of ["f", "x", " ", "ArrowRight", "ArrowLeft", "Enter"]) {
    expect(press(editor, { key: name }), name).toBe(true);
  }
  // Esc gehört dem Editor (er schließt sich, wenn er leer ist), nicht der Ansicht: Sie bleibt, wo sie ist.
  press(editor, { key: "Escape" });
  await settled();
  expect(patches(calls)).toHaveLength(0);
  expect(screen.getByRole("heading", { name: "Candidate 5 of 12", level: 2 })).toBeTruthy();

  // Hinter einem offenen Dialog (die Hilfe) ruhen sie ebenfalls.
  press(document.body, { key: "?", shiftKey: true });
  const dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
  for (const name of ["f", "x", "ArrowRight", "Escape"]) {
    press(within(dialog).getByRole("button", { name: "Close" }), { key: name });
  }
  expect(patches(calls)).toHaveLength(0);
  expect(screen.queryByRole("heading", { name: "Candidate 6 of 12" })).toBeNull();
});

test("auf der Bildbühne gehören Pfeile und Zeichen dem Viewer, die Bühne bekommt nicht von selbst den Fokus", async () => {
  const { router } = await openSingle(5);
  const stage = await screen.findByRole("application", { name: "Image view: Anchor Run" });
  expect(document.activeElement).not.toBe(stage);
  // Fokussiert, behandelt sie Pfeile selbst: kein Blättern, kein Markieren.
  stage.focus();
  press(stage, { key: "ArrowRight" });
  press(stage, { key: "f" });
  press(stage, { key: "Escape" });
  await settled();
  expect(router.state.location.search).toMatchObject({ c: 5 });
  expect(screen.getByRole("button", { name: "Favorite" }).getAttribute("aria-pressed")).toBe(
    "false",
  );
  // Daneben, auf der Seite, geht es.
  key("ArrowRight");
  await screen.findByRole("heading", { name: "Candidate 6 of 12", level: 2 });
});

test("? nennt die Kürzel der Ansicht: im Raster mit Enter, in der Einzelansicht mit Esc, mit Auswahl auch p", async () => {
  await open();
  const keys = () =>
    within(screen.getByRole("dialog", { name: "Keyboard shortcuts" }))
      .getAllByRole("term")
      .map((term) => [term.textContent, term.nextElementSibling?.textContent]);
  press(document.body, { key: "?", shiftKey: true });
  expect(keys()).toEqual([
    ["←", "Previous candidate"],
    ["→", "Next candidate"],
    ["Enter", "Open the candidate large"],
    ["f", "Mark as favorite (again: remove the mark)"],
    ["x", "Reject (again: remove the mark)"],
    ["Space", "Select for promotion"],
    ["?", "Show this overview"],
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  key(" ");
  press(document.body, { key: "?", shiftKey: true });
  expect(keys().map(([k]) => k)).toContain("p");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  key("Enter");
  await screen.findByRole("heading", { name: "Candidate 1 of 12", level: 2 });
  press(document.body, { key: "?", shiftKey: true });
  const single = keys().map(([k]) => k);
  expect(single).toContain("Esc");
  expect(single).not.toContain("Enter");
});

test("Kopf: Name und Beschreibung an Ort und Stelle ändern, der Slug bleibt", async () => {
  const { calls } = await open();
  fireEvent.click(screen.getByRole("button", { name: "Edit name" }));
  const name = screen.getByRole("textbox", { name: "Name" });
  fireEvent.change(name, { target: { value: "Anchor Run 2" } });
  fireEvent.submit(name.closest("form") as HTMLFormElement);
  expect(await screen.findByRole("heading", { name: "Anchor Run 2", level: 1 })).toBeTruthy();
  expect(calls.filter((c) => c.route === "PATCH /assets/set1").map((c) => c.body)).toEqual([
    { name: "Anchor Run 2" },
  ]);

  fireEvent.click(screen.getByRole("button", { name: "Edit description" }));
  const description = screen.getByRole("textbox", { name: "Description" });
  fireEvent.change(description, { target: { value: "Seeds 1001–1012" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Seeds 1001–1012")).toBeTruthy();
  // Die Adresse bleibt, das Raster auch.
  expect(screen.getByRole("list", { name: "Candidates" })).toBeTruthy();
});

test("Kopf: archivieren kennzeichnet das Set, wiederherstellen nimmt die Marke zurück; Übernehmen meldet 409 verständlich", async () => {
  await open();
  const header = () =>
    within(screen.getByRole("heading", { level: 1 }).closest("header") as HTMLElement);
  expect(header().queryByText("Archived")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Archive" }));
  expect(await header().findByText("Archived")).toBeTruthy();
  // Das Set bleibt lesbar; Übernehmen lehnt der Server ab, die Meldung sagt, was zu tun ist.
  fireEvent.click(within(tile(1)).getByRole("checkbox"));
  fireEvent.click(decisionBar().getByRole("button", { name: "Promote" }));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: "Promote" }));
  expect(
    await dialog.findByText("This set is archived. Restore it to promote candidates."),
  ).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  fireEvent.click(screen.getByRole("button", { name: "Restore" }));
  await waitFor(() => expect(header().queryByText("Archived")).toBeNull());
});

test("Kopf: verschieben in ein anderes Projekt öffnet das Set unter der neuen Adresse", async () => {
  const { calls, router } = await open(PATH, {
    projects: [SPACE, project("moon-base", { name: "Moon Base" })],
  });
  fireEvent.click(screen.getByRole("button", { name: "Move" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByRole("heading", { name: "Move candidate set" })).toBeTruthy();
  fireEvent.change(dialog.getByLabelText("Target project"), { target: { value: "moon-base" } });
  fireEvent.click(dialog.getByRole("button", { name: "Move" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/p/moon-base/sets/anchor-run"));
  expect(calls.filter((c) => c.route === "POST /assets/set1/move").map((c) => c.body)).toEqual([
    { project: "moon-base" },
  ]);
  expect(await screen.findByRole("list", { name: "Candidates" })).toBeTruthy();
});

test("alle Texte gibt es auf Deutsch", async () => {
  await openSingle(3, { versions: { set1: candidates({ 3: { mark: "favorite" } }) } });
  await i18n.changeLanguage("de");
  try {
    await screen.findByRole("heading", { name: "Kandidat 3 von 12", level: 2 });
    expect(screen.getByRole("button", { name: "Favorit" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(screen.getByRole("button", { name: "Verwerfen" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Voriger Kandidat" })).toBeTruthy();
    expect(screen.getByText("Zum Übernehmen auswählen")).toBeTruthy();
    key("Escape");
    await screen.findByRole("list", { name: "Kandidaten" });
    expect(screen.getByRole("link", { name: "Kandidat 3, Favorit" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Offen (11)" })).toBeTruthy();
    expect(screen.getByText("11 offen · 1 favorisiert · 0 verworfen")).toBeTruthy();
    key(" ");
    const bar = within(screen.getByRole("region", { name: "Entscheidung" }));
    expect(bar.getByText("Nichts dabei?")).toBeTruthy();
    expect(bar.getByText("1 gewählt · #3")).toBeTruthy();
    expect(bar.getByRole("button", { name: "Übernehmen" })).toBeTruthy();
    expect(bar.getByRole("button", { name: "Neuer Lauf …" })).toBeTruthy();
    expect(bar.getByRole("button", { name: "Keiner passt …" })).toBeTruthy();
    expect(bar.getByRole("button", { name: "Favoriten vergleichen · 1" })).toHaveProperty(
      "disabled",
      true,
    );
    const steps = within(screen.getByRole("list", { name: "Schritte dieses Laufs" }));
    expect(steps.getByText("Sichten")).toBeTruthy();
    expect(steps.getByText("1 von 12 markiert")).toBeTruthy();
    expect(steps.getByText("Finale")).toBeTruthy();
    expect(steps.getByText("Entscheiden")).toBeTruthy();
  } finally {
    await i18n.changeLanguage("en");
  }
});

test("200 Kandidaten: alle Kacheln und Bilder lazy, die Tastatur bleibt schnell", async () => {
  const many = Array.from({ length: 200 }, (_, i) => candidate("set1", i + 1));
  await open(PATH, { versions: { set1: many } });

  expect(numbers()).toHaveLength(200);
  const images = [...document.querySelectorAll<HTMLImageElement>("li[data-number] img")];
  expect(images).toHaveLength(200);
  expect(
    images.every(
      (img) => img.getAttribute("loading") === "lazy" && img.getAttribute("decoding") === "async",
    ),
  ).toBe(true);
  const start = performance.now();
  for (let i = 0; i < 20; i++) key("ArrowRight");
  expect(highlighted()).toBe("21");
  // Jede Taste rendert 200 Kacheln neu; auf dem NAS-Runner ist das rund das Zehnfache von lokal (gut 5 s statt 0,5 s). Die
  // Grenze fängt nur ein Ausufern ab und muss dort großzügig sein; der Test selbst hat ein Zeitlimit von 30 s.
  expect(performance.now() - start).toBeLessThan(20_000);
}, 30_000);

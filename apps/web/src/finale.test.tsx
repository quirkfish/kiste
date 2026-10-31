import type { Candidate } from "@kiste/api";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  type Call,
  candidate,
  type FakeState,
  fakeServer,
  hit,
  project,
  renderApp,
} from "./test-utils";

const SPACE = project("space-boys", { name: "Space Boys" });
const SET = hit("space-boys", "Schiff, Lauf 2", {
  id: "set1",
  kind: "candidate_set",
  currentVersion: 12,
});
const SET_PATH = "/p/space-boys/sets/schiff-lauf-2";

/** Kein anderes Set wartet: Nach der Entscheidung geht es in den Eingang, der Hinweis führt zum neuen Asset. */
async function promotedToSchiff(router: ReturnType<typeof renderApp>) {
  await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  expect(screen.getByRole("link", { name: "Open asset" }).getAttribute("href")).toBe(
    "/p/space-boys/a/schiff",
  );
}

/** Nach einem Ausgang geht es in den Eingang, der Hinweis führt zurück zum Set. */
async function backToSet(router: ReturnType<typeof renderApp>) {
  await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  fireEvent.click(screen.getByRole("link", { name: "Back to the set" }));
  await waitFor(() => expect(router.state.location.pathname).toBe(SET_PATH));
}
const FINALE = `${SET_PATH}/finale?c=3,7,11`;
const PROMOTE = "POST /candidate-sets/set1/promote";
const OUTCOME = "PUT /candidate-sets/set1/outcome";
const NEW_COMMENTS = "POST /assets/a-space-boys-schiff/comments";
const IMAGE = { auto: { image: { width: 4000, height: 3000 } } };

/** 12 Kandidaten mit Bild (4000 × 3000 laut Metadaten) und Seed; `marks` überschreibt einzelne. */
const candidates = (marks: Record<number, Partial<Candidate>> = {}) =>
  Array.from({ length: 12 }, (_, i) =>
    candidate("set1", i + 1, {
      metadata: IMAGE,
      provenance: { seed: 1000 + i + 1 },
      ...marks[i + 1],
    }),
  );
/** Favoriten 3, 7 und 11. */
const FAVORITES = {
  3: { mark: "favorite" },
  7: { mark: "favorite" },
  11: { mark: "favorite" },
} as const;

/** Der Rahmen jeder Bühne hat in jsdom keine Größe; hier misst er 800 × 600. */
beforeEach(() => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  Element.prototype.setPointerCapture = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(Element.prototype, "setPointerCapture");
});

async function open(extra: Partial<FakeState> = {}, path = FINALE) {
  const calls = fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [SET],
    versions: { set1: candidates(FAVORITES) },
    ...extra,
  });
  const router = renderApp(path);
  await screen.findByRole("heading", { name: "Finale", level: 1 });
  // Die Bühnen erscheinen erst, wenn die Renditions der Kandidaten da sind.
  await waitFor(() =>
    expect(screen.queryAllByRole("application")).toHaveLength(
      screen.queryAllByRole("article").length,
    ),
  );
  return { calls, router };
}

const decision = () => within(screen.getByRole("complementary", { name: "Decision" }));
const card = (n: number) => within(screen.getByRole("article", { name: `Candidate ${n}` }));
const best = (n: number) => card(n).getByRole("radio", { name: "Best" });
const calls = (all: Call[], route: string) => all.filter((c) => c.route === route);
const keyDown = (target: Element, init: KeyboardEventInit) =>
  fireEvent.keyDown(target, { bubbles: true, cancelable: true, ...init });
const key = (name: string) => keyDown(document.body, { key: name });
const announced = () => document.querySelector("[data-slot=announcement]")?.textContent;
/** Der Text der Vorschau „was der Agent liest“ (Zeilen in einem `pre`). */
const reads = (agent: string) =>
  screen.getByRole("region", { name: `${agent} reads` }).querySelector("pre")?.textContent;
/** Die Namen der Karten in der Reihenfolge, in der sie stehen. */
const cardNames = () =>
  screen.getAllByRole("article").map((article) => article.getAttribute("aria-label"));

/** Setzt einen Punkt in der Mitte der Bühne des Besten `n` (`P`, dann Enter) und schreibt seinen Text. */
async function setPoint(n: number, text: string) {
  key("p");
  const stage = screen.getByRole("application", { name: `Image view: Candidate ${n}` });
  keyDown(stage, { key: "Enter" });
  const field = await screen.findByRole("combobox", { name: /^Text of point/ });
  fireEvent.change(field, { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Add point" }));
  await screen.findByText(text);
}

// Der erste Test der Datei lädt die Routen-Chunks kalt; auf dem NAS-Runner braucht er dafür mehrere Sekunden.
test("das Finale zeigt die Favoriten aus der Adresse nebeneinander, mit Nummer, Seed und Angaben; der Kopf nennt die Schritte", async () => {
  await open();
  expect(cardNames()).toEqual(["Candidate 3", "Candidate 7", "Candidate 11"]);
  expect(screen.getByRole("heading", { name: "Finale", level: 1 })).toBe(document.activeElement);
  expect(card(3).getByText("seed 1003")).toBeTruthy();
  expect(card(11).getByText("seed 1011")).toBeTruthy();
  expect(card(3).getByText("4,000 × 3,000 px")).toBeTruthy();
  // Die Bühne jeder Karte trägt den Namen des Kandidaten.
  expect(screen.getByRole("application", { name: "Image view: Candidate 7" })).toBeTruthy();
  const steps = within(screen.getByRole("list", { name: "Steps of this run" }));
  expect(steps.getByText("Finale").closest("li")?.getAttribute("aria-current")).toBe("step");
  expect(steps.getByText("3 favorites")).toBeTruthy();
  // Der Weg zurück: der Link im Kopf nennt das Set.
  expect(screen.getByRole("link", { name: "Schiff, Lauf 2 · contact sheet" })).toBeTruthy();
  // Noch ist nichts gewählt: Die Schaltfläche der Entscheidung wartet.
  expect(decision().getByRole("button", { name: /Choose how to go on/ })).toHaveProperty(
    "disabled",
    true,
  );
  expect(screen.getByText("Choose the best candidate first. Points are set on it.")).toBeTruthy();
}, 30_000);

test("die Adresse bestimmt, welche Favoriten verglichen werden: nur Favoriten, mindestens zwei, sonst die ersten", async () => {
  await open({}, `${SET_PATH}/finale?c=11,3`);
  expect(cardNames()).toEqual(["Candidate 3", "Candidate 11"]);
  cleanup();
  // Eine Nummer, die kein Favorit ist, zählt nicht; bleibt weniger als zwei, gelten die ersten Favoriten.
  await open({}, `${SET_PATH}/finale?c=3,5`);
  expect(cardNames()).toEqual(["Candidate 3", "Candidate 7", "Candidate 11"]);
  cleanup();
  await open({}, `${SET_PATH}/finale`);
  expect(cardNames()).toEqual(["Candidate 3", "Candidate 7", "Candidate 11"]);
});

test("mit weniger als zwei Favoriten gibt es nichts zu vergleichen: Hinweis und Weg zurück, keine Entscheidung", async () => {
  await open({ versions: { set1: candidates({ 3: { mark: "favorite" } }) } });
  expect(await screen.findByText("Not enough favorites to compare")).toBeTruthy();
  expect(screen.queryByRole("complementary", { name: "Decision" })).toBeNull();
  expect(screen.queryAllByRole("article")).toHaveLength(0);
  const back = screen.getByRole("link", { name: "Back to the contact sheet" });
  expect(back.getAttribute("href")).toBe(SET_PATH);
});

test("bei mehr als vier Favoriten wählt man, welche verglichen werden: zwei bis vier", async () => {
  const six = Object.fromEntries(
    [1, 2, 4, 5, 6, 8].map((n) => [n, { mark: "favorite" as const }]),
  ) as Record<number, Partial<Candidate>>;
  const { router } = await open({ versions: { set1: candidates(six) } }, `${SET_PATH}/finale`);
  // Die ersten vier stehen da; die Auswahl nennt alle sechs.
  expect(cardNames()).toEqual(["Candidate 1", "Candidate 2", "Candidate 4", "Candidate 5"]);
  const pick = within(screen.getByRole("group", { name: "Compare these favorites (2 to 4)" }));
  const boxes = pick.getAllByRole("checkbox") as HTMLInputElement[];
  expect(boxes).toHaveLength(6);
  expect(boxes.map((b) => b.checked)).toEqual([true, true, true, true, false, false]);
  // Vier sind das Höchste: Die übrigen sind gesperrt, bis einer abgewählt wird.
  expect(boxes[4]?.disabled).toBe(true);
  fireEvent.click(boxes[1] as HTMLInputElement);
  await waitFor(() => expect(cardNames()).toEqual(["Candidate 1", "Candidate 4", "Candidate 5"]));
  expect(router.state.location.search).toMatchObject({ c: "1,4,5" });
  fireEvent.click((pick.getAllByRole("checkbox") as HTMLInputElement[])[5] as HTMLInputElement);
  await waitFor(() =>
    expect(cardNames()).toEqual(["Candidate 1", "Candidate 4", "Candidate 5", "Candidate 8"]),
  );
});

test("Bester wählen und Übernehmen: Name ist der des Sets ohne Laufangabe und im Feld markiert, die Vorschau nennt das Ziel; danach führt der Hinweis zum Asset", async () => {
  const { calls: all, router } = await open();
  fireEvent.click(best(7));
  expect(best(7)).toHaveProperty("checked", true);
  expect(announced()).toBe("Candidate 7 is the best.");
  key("1"); // „Promote“ wählen

  const name = (await decision().findByLabelText("Name of the new asset")) as HTMLInputElement;
  expect(name.value).toBe("Schiff");
  expect(document.activeElement).toBe(name);
  expect([name.selectionStart, name.selectionEnd]).toEqual([0, "Schiff".length]);
  expect(
    decision().getByText(
      "#7 becomes the new asset “Schiff” (v1). Agent does not have to do anything.",
    ),
  ).toBeTruthy();
  expect(reads("Agent")).toBe(
    "CANDIDATE  MARK      PROMOTED TO\n#7         favorite  space-boys/schiff v1",
  );

  fireEvent.click(decision().getByRole("button", { name: /Promote #7/ }));
  await promotedToSchiff(router);
  expect(calls(all, PROMOTE)).toHaveLength(1);
  expect(calls(all, PROMOTE)[0]?.body).toEqual({
    ids: ["set1-v7"],
    target: { kind: "new-asset", name: "Schiff" },
  });
  expect(calls(all, PROMOTE)[0]?.headers.get("idempotency-key")).toMatch(/^[0-9a-f]{32}$/);
});

test("ohne Bester oder ohne Ziel sagt die Schaltfläche, was fehlt, und tut nichts", async () => {
  const { calls: all } = await open();
  key("1");
  const submit = await decision().findByRole("button", { name: "Promote" });
  expect(submit).toHaveProperty("disabled", true);
  expect(decision().getByText("Choose the best candidate first.")).toBeTruthy();
  keyDown(document.body, { key: "Enter", metaKey: true });
  expect(calls(all, PROMOTE)).toHaveLength(0);

  fireEvent.click(best(3));
  fireEvent.change(decision().getByLabelText("Name of the new asset"), { target: { value: " " } });
  expect(decision().getByText("Give the new asset a name.")).toBeTruthy();
  fireEvent.click(decision().getByRole("radio", { name: "New version of an existing asset" }));
  expect(decision().getByText("Choose the asset that gets the new version.")).toBeTruthy();
});

test("ein schon übernommener Favorit lässt sich nicht als Bester wählen und nennt sein Ziel", async () => {
  await open({
    versions: {
      set1: candidates({
        ...FAVORITES,
        7: {
          mark: "favorite",
          promoted: {
            versionId: "x",
            assetId: "a-x",
            ref: "space-boys/anker",
            version: 1,
            by: null,
            at: "2026-10-19T12:00:00.000Z",
          },
        },
      }),
    },
  });
  expect(best(7)).toHaveProperty("disabled", true);
  expect(card(7).getByRole("link", { name: "space-boys/anker" }).getAttribute("href")).toBe(
    "/p/space-boys/a/anker",
  );
});

test("die Pfeiltasten im Auswahlfeld wechseln den Weg, ohne den Fokus ins Formular zu nehmen; ein Klick nimmt ihn mit", async () => {
  await open();
  const promote = decision().getByRole("radio", { name: /^Promote (?!&)/ });
  const improve = decision().getByRole("radio", { name: /^Promote & improve/ });
  promote.focus();
  fireEvent.click(promote); // eine Taste löst auch einen Klick aus, aber ohne `detail`
  expect(promote).toHaveProperty("checked", true);
  expect(document.activeElement).toBe(promote);
  // Pfeil nach unten: Der Browser wählt den nächsten Knopf und löst ihn aus (detail 0).
  fireEvent.click(improve, { detail: 0 });
  expect(improve).toHaveProperty("checked", true);
  expect(document.activeElement).not.toBe(decision().queryByLabelText("Name of the new asset"));
  // Mit der Maus (detail 1) liegt der Fokus danach im Feld.
  fireEvent.click(decision().getByRole("radio", { name: /^New run/ }), { detail: 1 });
  expect(document.activeElement).toBe(decision().getByLabelText("Note for Agent (optional)"));
});

test("Esc führt zurück zum Kontaktabzug", async () => {
  const { router } = await open();
  key("Escape");
  await waitFor(() => expect(router.state.location.pathname).toBe(SET_PATH));
});

test("Keiner passt im Finale: Alle offenen verwerfen ist angekreuzt, ⌘↵ fragt einmal nach, die Bestätigung schickt ab; das Set zeigt den Ausgang", async () => {
  const { calls: all, router } = await open();
  key("4");
  const reject = (await decision().findByRole("checkbox", {
    name: /Reject all 9 open candidates/,
  })) as HTMLInputElement;
  expect(reject.checked).toBe(true);
  expect(
    decision().getByText("All 9 open candidates are rejected. Tell Agent what went wrong."),
  ).toBeTruthy();
  fireEvent.click(decision().getByRole("button", { name: "Level of detail" }));
  const note = decision().getByLabelText("Note for Agent (optional)");
  fireEvent.change(note, { target: { value: "Alles zu rund." } });
  expect(reads("Agent")).toBe(
    "Run decision: none fits, by @rainer\n  Basis: #3 #7 #11\n  Reasons: level of detail\n  Note:\n    Alles zu rund.",
  );

  keyDown(note, { key: "Enter", metaKey: true });
  await screen.findByRole("heading", { name: "None of the candidates fits?" });
  expect(calls(all, OUTCOME)).toHaveLength(0); // erst die Rückfrage
  fireEvent.click(screen.getByRole("button", { name: "Yes, none fits" }));

  await backToSet(router);
  expect(calls(all, OUTCOME)[0]?.body).toEqual({
    outcome: "none",
    reasons: ["detail"],
    note: "Alles zu rund.",
    rejectAll: true,
  });
  // Das Set zeigt den Ausgang, und alle offenen Kandidaten sind verworfen.
  const band = within(await screen.findByRole("region", { name: "Decision on this run" }));
  expect(band.getByText("None fits")).toBeTruthy();
  expect(band.getByText("Basis: #3 #7 #11 · Reasons: Level of detail")).toBeTruthy();
  await waitFor(() =>
    expect(document.querySelector('li[data-number="5"] a')?.getAttribute("aria-label")).toBe(
      "Candidate 5, Rejected",
    ),
  );
  expect(document.querySelector('li[data-number="7"] a')?.getAttribute("aria-label")).toBe(
    "Candidate 7, Favorite",
  );
}, 30_000);

test("Neuer Lauf im Finale: die Favoriten sind die Basis, Gründe und Notiz gehen mit", async () => {
  const { calls: all, router } = await open();
  key("3");
  await decision().findByText(
    "Nothing fitting yet, but a direction: Agent starts again, based on the favorites #3 #7 #11.",
  );
  fireEvent.click(decision().getByRole("button", { name: "Style" }));
  fireEvent.change(decision().getByLabelText("Note for Agent (optional)"), {
    target: { value: "Mehr wie #3." },
  });
  fireEvent.click(decision().getByRole("button", { name: /Request new run/ }));
  await backToSet(router);
  expect(calls(all, OUTCOME)[0]?.body).toEqual({
    outcome: "refine",
    reasons: ["style"],
    note: "Mehr wie #3.",
    rejectAll: false,
  });
  expect(await screen.findByText("New run requested")).toBeTruthy();
});

test("Punkte am Besten: setzen, Text eingeben, in der Liste mit Ort sehen, entfernen; sie gehören dem Kandidaten", async () => {
  await open();
  fireEvent.click(best(7));
  expect(screen.getByRole("heading", { name: "Points on #7" })).toBeTruthy();
  expect(screen.getByText("No points yet.")).toBeTruthy();

  await setPoint(7, "Heck breiter");
  const item = within(screen.getByText("Heck breiter").closest("li") as HTMLElement);
  expect(item.getByText("x 0.50 · y 0.50")).toBeTruthy();
  expect(announced()).toBe("Point 1 added to candidate 7.");
  // Der Marker steht auf der Karte des Besten, nicht auf den anderen.
  expect(card(7).getAllByRole("button", { name: /Point 1/ }).length).toBeGreaterThan(0);
  expect(card(3).queryByRole("button", { name: /Point 1/ })).toBeNull();

  // Ein anderer Bester hat seine eigenen Punkte; der erste behält seine.
  fireEvent.click(best(3));
  expect(screen.getByRole("heading", { name: "Points on #3" })).toBeTruthy();
  expect(screen.queryByText("Heck breiter")).toBeNull();
  fireEvent.click(best(7));
  expect(screen.getByText("Heck breiter")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Remove point 1" }));
  expect(screen.queryByText("Heck breiter")).toBeNull();
  expect(announced()).toBe("Point 1 removed.");
});

test("Übernehmen & verbessern: erst die Übernahme, dann die Punkte als Kommentare mit Anker an der neuen Version, in dieser Reihenfolge; danach führt der Hinweis zum Asset", async () => {
  const { calls: all, router } = await open();
  fireEvent.click(best(7));
  await setPoint(7, "Heck breiter");
  await setPoint(7, "Kabine kleiner");
  key("2");
  expect(
    await decision().findByText("Like above, and your 2 points go to Agent as feedback."),
  ).toBeTruthy();
  expect(reads("Agent")).toBe(
    "Thread  v1  (yours)\n  Location: x 0.5 · y 0.5\n  @rainer:\n    Heck breiter\nThread  v1  (yours)\n  Location: x 0.5 · y 0.5\n  @rainer:\n    Kabine kleiner",
  );

  fireEvent.click(decision().getByRole("button", { name: /Promote & send 2 points/ }));
  await promotedToSchiff(router);
  // Die Reihenfolge der Aufrufe: die Übernahme zuerst, dann ein Kommentar je Punkt.
  const order = all
    .filter((c) => c.route === PROMOTE || c.route === NEW_COMMENTS)
    .map((c) => (c.route === PROMOTE ? "promote" : `comment: ${c.body?.body}`));
  expect(order).toEqual(["promote", "comment: Heck breiter", "comment: Kabine kleiner"]);
  expect(calls(all, PROMOTE)[0]?.headers.get("idempotency-key")).toMatch(/^[0-9a-f]{32}$/);
  expect(calls(all, NEW_COMMENTS).map((c) => c.body)).toEqual([
    { body: "Heck breiter", version: 1, anchor: { kind: "point", x: 0.5, y: 0.5 } },
    { body: "Kabine kleiner", version: 1, anchor: { kind: "point", x: 0.5, y: 0.5 } },
  ]);
}, 30_000);

test("schlägt ein Kommentar fehl, bleibt die Übernahme: „Try again“ wiederholt nur den fehlenden, nichts wird doppelt angelegt", async () => {
  const { calls: all, router } = await open({
    intercept: ({ route, body, nth }) =>
      route === NEW_COMMENTS && body?.body === "Kabine kleiner" && nth === 2 ? "fail" : undefined,
  });
  fireEvent.click(best(7));
  await setPoint(7, "Heck breiter");
  await setPoint(7, "Kabine kleiner");
  key("2");
  fireEvent.click(await decision().findByRole("button", { name: /Promote & send 2 points/ }));

  // Die Übernahme steht, der zweite Punkt kam nicht an: die Ansicht bleibt und bietet „Try again“.
  const failure = await decision().findByRole("alert");
  expect(within(failure).getByText("Promoted as space-boys/schiff v1.")).toBeTruthy();
  expect(within(failure).getByText("1 of 2 points could not be sent.")).toBeTruthy();
  expect(router.state.location.pathname).toBe(`${SET_PATH}/finale`);
  expect(calls(all, PROMOTE)).toHaveLength(1);
  expect(calls(all, NEW_COMMENTS)).toHaveLength(2);
  const items = screen.getAllByRole("listitem").filter((li) => li.hasAttribute("data-point"));
  expect(within(items[0] as HTMLElement).getByText("Sent")).toBeTruthy();
  expect(within(items[1] as HTMLElement).getByText("Could not be sent")).toBeTruthy();
  // Die Punkte lassen sich nicht mehr ändern, und die Entscheidung ist gesperrt.
  expect(screen.queryByRole("button", { name: /Remove point/ })).toBeNull();
  expect(decision().getByRole("radio", { name: /^Promote (?!&)/ })).toHaveProperty(
    "disabled",
    true,
  );

  fireEvent.click(within(failure).getByRole("button", { name: "Try again" }));
  await promotedToSchiff(router);
  expect(calls(all, PROMOTE)).toHaveLength(1); // keine zweite Übernahme
  expect(calls(all, NEW_COMMENTS).map((c) => c.body?.body)).toEqual([
    "Heck breiter",
    "Kabine kleiner",
    "Kabine kleiner",
  ]);
}, 30_000);

test("ging die Antwort auf einen Kommentar verloren, sieht „Try again“ erst nach und legt den Thread nicht noch einmal an", async () => {
  const { calls: all, router } = await open({
    intercept: ({ route, nth }) => (route === NEW_COMMENTS && nth === 1 ? "lost" : undefined),
  });
  fireEvent.click(best(7));
  await setPoint(7, "Heck breiter");
  key("2");
  fireEvent.click(await decision().findByRole("button", { name: /Promote & send 1 point/ }));
  const failure = await decision().findByRole("alert");
  expect(calls(all, NEW_COMMENTS)).toHaveLength(1); // der Server hat ihn angelegt, die Antwort fehlt

  fireEvent.click(within(failure).getByRole("button", { name: "Try again" }));
  await promotedToSchiff(router);
  expect(calls(all, "GET /assets/a-space-boys-schiff/comments").length).toBeGreaterThan(0);
  // Kein zweiter Aufruf: Der Thread ist da, genau einmal.
  expect(calls(all, NEW_COMMENTS)).toHaveLength(1);
  expect(calls(all, PROMOTE)).toHaveLength(1);
}, 30_000);

test("scheitert die Übernahme, passiert nichts weiter: keine Kommentare, die Punkte bleiben bearbeitbar; ein neuer Versuch nimmt denselben Schlüssel", async () => {
  const failing = [PROMOTE];
  const { calls: all, router } = await open({ failing });
  fireEvent.click(best(7));
  await setPoint(7, "Heck breiter");
  key("2");
  const submit = await decision().findByRole("button", { name: /Promote & send 1 point/ });
  fireEvent.click(submit);
  expect((await decision().findByRole("alert")).textContent).toBe("Internal server error");
  expect(calls(all, NEW_COMMENTS)).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Remove point 1" })).toBeTruthy();
  expect(router.state.location.pathname).toBe(`${SET_PATH}/finale`);

  failing.length = 0;
  fireEvent.click(decision().getByRole("button", { name: /Promote & send 1 point/ }));
  await promotedToSchiff(router);
  const keys = calls(all, PROMOTE).map((c) => c.headers.get("idempotency-key"));
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
  expect(calls(all, NEW_COMMENTS)).toHaveLength(1);
}, 30_000);

test("gekoppelter Zoom: die Schaltflächen über den Karten zoomen alle Bilder, die Kopplung lässt sich lösen", async () => {
  await open();
  const scale = (n: number) => {
    const img = within(screen.getByRole("article", { name: `Candidate ${n}` })).getByRole("img", {
      name: `Candidate ${n}`,
    });
    const transform = (img.parentElement as HTMLElement).style.transform;
    return Number(/scale\(([\d.]+)\)/.exec(transform)?.[1]);
  };
  const fit = scale(3);
  expect(fit).toBeCloseTo(0.2, 6);
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  expect(scale(3)).toBeCloseTo(0.25, 6);
  expect(scale(7)).toBeCloseTo(0.25, 6);
  expect(scale(11)).toBeCloseTo(0.25, 6);
  fireEvent.click(screen.getByRole("button", { name: "Fit to window" }));
  expect(scale(11)).toBeCloseTo(0.2, 6);

  // Ohne Kopplung ändert eine Karte nur sich, und die Schaltflächen ruhen.
  fireEvent.click(screen.getByRole("checkbox", { name: "Couple views" }));
  expect(screen.getByRole("button", { name: "Zoom in" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  keyDown(screen.getByRole("application", { name: "Image view: Candidate 7" }), { key: "+" });
  expect(scale(7)).toBeCloseTo(0.25, 6);
  expect(scale(3)).toBeCloseTo(0.2, 6);
});

test("das Finale gibt es auch auf Deutsch", async () => {
  await open();
  await i18n.changeLanguage("de");
  try {
    expect(await screen.findByRole("heading", { name: "Finale", level: 1 })).toBeTruthy();
    const side = within(screen.getByRole("complementary", { name: "Entscheidung" }));
    expect(side.getByText("Schritt 3 · was bekommt Agent als Nächstes?")).toBeTruthy();
    expect(side.getByRole("radio", { name: /^Übernehmen (?!&)/ })).toBeTruthy();
    expect(side.getByRole("radio", { name: /^Übernehmen & verbessern/ })).toBeTruthy();
    expect(side.getByRole("radio", { name: /^Neuer Lauf/ })).toBeTruthy();
    expect(side.getByRole("radio", { name: /^Keiner passt/ })).toBeTruthy();
    expect(screen.getAllByRole("radio", { name: "Bester" })).toHaveLength(3);
    fireEvent.click(screen.getAllByRole("radio", { name: "Bester" })[0] as HTMLElement);
    expect(screen.getByText(/^Punkte an #/)).toBeTruthy();
    expect(
      screen.getByText(
        "Ein Klick oder Tipp aufs Bild setzt einen Punkt. Er merkt sich die Stelle.",
      ),
    ).toBeTruthy();
    act(() => key("1"));
    expect(await side.findByLabelText("Name des neuen Assets")).toHaveProperty("value", "Schiff");
  } finally {
    await i18n.changeLanguage("en");
  }
});

/** Die Reihe der Karten und ihre Karten messen in jsdom nichts; hier ist die Reihe 390 breit, jede Karte 300, mit 12 Abstand. */
function mockRow() {
  const measure = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function (this: Element) {
    return this.hasAttribute("data-swipe") ? 390 : 800;
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(300);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const row = this.closest("[data-swipe]");
    if (this.tagName !== "ARTICLE" || !row) return measure.call(this);
    const index = [...row.children].filter((child) => child.tagName === "ARTICLE").indexOf(this);
    const left = index * 312 - row.scrollLeft;
    return {
      x: left,
      y: 0,
      left,
      top: 0,
      width: 300,
      height: 400,
      right: left + 300,
      bottom: 400,
      toJSON: () => ({}),
    };
  });
}

test("Handy: die Anzeige nennt die Karte vorn und folgt dem Wischen; die Pfeile fahren zur nächsten Karte", async () => {
  mockRow();
  const scrollTo = vi.fn();
  Element.prototype.scrollTo = scrollTo;
  try {
    await open();
    const row = document.querySelector("[data-swipe]") as HTMLElement;
    expect(row.querySelectorAll(":scope > article")).toHaveLength(3);
    // Am Anfang liegt die erste Karte vorn; zurück gibt es nichts.
    expect(screen.getByText("#3 · 1 of 3")).toBeTruthy();
    const next = screen.getByRole("button", { name: "Next candidate" });
    const previous = screen.getByRole("button", { name: "Previous candidate" });
    expect(previous.getAttribute("aria-disabled")).toBe("true");
    expect(next.getAttribute("aria-disabled")).toBeNull();

    // Ein Tipp auf „weiter“ fährt zur zweiten Karte: Sie beginnt am Rand der Reihe (mit 16 px Abstand).
    fireEvent.click(next);
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 312 - 16, behavior: "smooth" });

    // Der Finger wischt bis zur zweiten, dann bis zur letzten Karte: Die Anzeige folgt, und „weiter“ ist am Ende gesperrt.
    row.scrollLeft = 312;
    fireEvent.scroll(row);
    expect(await screen.findByText("#7 · 2 of 3")).toBeTruthy();
    row.scrollLeft = 624;
    fireEvent.scroll(row);
    expect(await screen.findByText("#11 · 3 of 3")).toBeTruthy();
    expect(next.getAttribute("aria-disabled")).toBe("true");
    expect(previous.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(previous);
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 312 - 16, behavior: "smooth" });
  } finally {
    Reflect.deleteProperty(Element.prototype, "scrollTo");
  }
});

test("Handy: der Knopf „Decide“ öffnet die Entscheidung (der Fokus geht hinein), Esc schließt sie und führt den Fokus zurück", async () => {
  const { router } = await open();
  const open_ = screen.getByRole("button", { name: "Decide" });
  const sheet = screen.getByRole("complementary", { name: "Decision" });
  expect(open_.getAttribute("aria-expanded")).toBe("false");

  fireEvent.click(open_);
  expect(open_.getAttribute("aria-expanded")).toBe("true");
  await waitFor(() => expect(document.activeElement).toBe(sheet));
  // Was man in der Entscheidung wählt, bleibt, wenn das Blatt zu und wieder auf geht.
  fireEvent.click(within(sheet).getByRole("radio", { name: /^None fits/ }));
  fireEvent.change(within(sheet).getByRole("textbox", { name: /^Note for/ }), {
    target: { value: "Alle zu dunkel" },
  });

  // Das erste Esc schließt das Blatt, der Fokus kehrt zum Knopf zurück; die Seite bleibt, wo sie ist.
  key("Escape");
  await waitFor(() => expect(open_.getAttribute("aria-expanded")).toBe("false"));
  expect(document.activeElement).toBe(open_);
  expect(router.state.location.pathname).toBe(`${SET_PATH}/finale`);
  fireEvent.click(open_);
  expect(within(sheet).getByRole("textbox", { name: /^Note for/ })).toHaveProperty(
    "value",
    "Alle zu dunkel",
  );
  // Das Schließen-Kreuz tut dasselbe wie Esc.
  fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
  expect(open_.getAttribute("aria-expanded")).toBe("false");
  // Ohne Blatt führt Esc wie bisher zurück zum Kontaktabzug.
  key("Escape");
  await waitFor(() => expect(router.state.location.pathname).toBe(SET_PATH));
});

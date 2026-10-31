import type { Candidate, UserRef } from "@kiste/api";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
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
const SET = hit("space-boys", "Anchor Run", {
  id: "set1",
  kind: "candidate_set",
  currentVersion: 12,
});
const PATH = "/p/space-boys/sets/anchor-run";
const OUTCOME = "PUT /candidate-sets/set1/outcome";
const BLENDER: UserRef = { id: "u-blender", handle: "blender-bot", name: "Blender", kind: "agent" };
const PROMOTED = {
  versionId: "x",
  assetId: "a-x",
  ref: "space-boys/x",
  version: 1,
  by: null,
  at: "2026-10-19T12:00:00.000Z",
};

/** 12 Kandidaten; der erste stammt von Blender (so heißt der Agent im Dialog), `marks` überschreibt einzelne. */
const candidates = (marks: Record<number, Partial<Candidate>> = {}) =>
  Array.from({ length: 12 }, (_, i) =>
    candidate("set1", i + 1, { creator: i === 0 ? BLENDER : null, ...marks[i + 1] }),
  );
const FAVORITES = { 3: { mark: "favorite" }, 11: { mark: "favorite" } } as const;

afterEach(cleanup);

async function open(extra: Partial<FakeState> = {}, path = PATH) {
  const calls = fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [SET],
    versions: { set1: candidates() },
    ...extra,
  });
  const router = renderApp(path);
  await screen.findByRole("list", { name: "Candidates" });
  return { calls, router };
}

const bar = () => within(screen.getByRole("region", { name: "Decision" }));
const dialog = () => within(screen.getByRole("dialog"));
const band = () => screen.queryByRole("region", { name: "Decision on this run" });
const tile = (n: number) => document.querySelector(`li[data-number="${n}"]`) as HTMLElement;
const label = (n: number) => within(tile(n)).getByRole("link").getAttribute("aria-label");
const announced = () => document.querySelector("[data-slot=announcement]")?.textContent;
const calls = (all: Call[], route: string) => all.filter((c) => c.route === route);
/** Das Eingabefeld der Notiz im Dialog. */
const note = (agent = "Blender") => dialog().getByLabelText(`Note for ${agent} (optional)`);
/** Der Text der Vorschau „was der Agent liest“. */
const reads = (agent = "Blender") =>
  within(screen.getByRole("region", { name: `${agent} reads` })).getByText(/Run decision/)
    .textContent;
const keyDown = (target: Element, init: KeyboardEventInit) =>
  fireEvent.keyDown(target, { bubbles: true, cancelable: true, ...init });

// Der erste Test der Datei lädt die Routen-Chunks kalt; auf dem NAS-Runner braucht er dafür mehrere Sekunden.
test("Neuer Lauf …: Dialog mit Basis und Vorschau, `refine` mit Gründen und Notiz, danach zeigt das Set den Ausgang; Zurücknehmen nimmt ihn weg", async () => {
  const { calls: all } = await open({ versions: { set1: candidates(FAVORITES) } });
  expect(band()).toBeNull();

  fireEvent.click(bar().getByRole("button", { name: "New run …" }));
  expect(await dialog().findByRole("heading", { name: "New run" })).toBeTruthy();
  // Die Favoriten sind die Richtung; die Vorschau zeigt, was Blender in `kiste feedback` liest.
  expect(
    dialog().getByText(
      "Nothing fitting yet, but a direction: Blender starts again, based on the favorites #3 #11.",
    ),
  ).toBeTruthy();
  expect(reads()).toBe("Run decision: new run, by @rainer\n  Basis: #3 #11");

  fireEvent.click(dialog().getByRole("button", { name: "Proportions" }));
  fireEvent.click(dialog().getByRole("button", { name: "Style" }));
  expect(dialog().getByRole("button", { name: "Style" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.change(note(), { target: { value: "Mehr wie #3." } });
  expect(reads()).toBe(
    "Run decision: new run, by @rainer\n  Basis: #3 #11\n  Reasons: proportions, style\n  Note:\n    Mehr wie #3.",
  );

  fireEvent.click(dialog().getByRole("button", { name: /Request new run/ }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(calls(all, OUTCOME)).toHaveLength(1);
  expect(calls(all, OUTCOME)[0]?.body).toEqual({
    outcome: "refine",
    reasons: ["proportions", "style"],
    note: "Mehr wie #3.",
    rejectAll: false,
  });
  expect(calls(all, OUTCOME)[0]?.headers.get("idempotency-key")).toMatch(/^[0-9a-f]{32}$/);
  // Kein anderes Set wartet: Es geht in den Eingang; der Hinweis sagt es und führt zurück.
  await screen.findByText("New run requested.");
  fireEvent.click(await screen.findByRole("link", { name: "Back to the set" }));

  // Das Set zeigt den Ausgang: wer, Basis, Gründe, Notiz.
  const shown = within(await screen.findByRole("region", { name: "Decision on this run" }));
  expect(shown.getByText("New run requested")).toBeTruthy();
  expect(shown.getByText(/^Rainer, /)).toBeTruthy();
  expect(shown.getByText("Basis: #3 #11 · Reasons: Proportions, Style")).toBeTruthy();
  expect(shown.getByText("Mehr wie #3.")).toBeTruthy();
  // „Entscheiden“ ist erledigt, die Markierungen blieben.
  expect(label(3)).toBe("Candidate 3, Favorite");

  fireEvent.click(shown.getByRole("button", { name: "Withdraw" }));
  await waitFor(() => expect(band()).toBeNull());
  expect(calls(all, "DELETE /candidate-sets/set1/outcome")).toHaveLength(1);
  expect(announced()).toBe("Decision withdrawn.");
}, 30_000);

test("Keiner passt …: Alle offenen verwerfen ist vorangekreuzt, eine Rückfrage nennt die Folgen, erst die Bestätigung schickt ab", async () => {
  const { calls: all } = await open({
    versions: { set1: candidates({ 3: { mark: "favorite" }, 2: { promoted: PROMOTED } }) },
  });

  fireEvent.click(bar().getByRole("button", { name: "None fits …" }));
  await dialog().findByRole("heading", { name: "None fits" });
  // Offen sind die Kandidaten ohne Markierung, die nicht übernommen sind: 12 − 1 Favorit − 1 übernommen.
  const reject = dialog().getByRole("checkbox", {
    name: /Reject all 10 open candidates/,
  }) as HTMLInputElement;
  expect(reject.checked).toBe(true);
  expect(reads()).toBe("Run decision: none fits, by @rainer\n  Basis: #3");
  fireEvent.click(dialog().getByRole("button", { name: "Level of detail" }));
  fireEvent.change(note(), { target: { value: "Alles zu rund." } });

  fireEvent.click(dialog().getByRole("button", { name: /Report: none fits/ }));
  const question = within(
    await screen
      .findByRole("heading", { name: "None of the candidates fits?" })
      .then((h) => h.closest("[role=dialog]") as HTMLElement),
  );
  expect(
    question.getByText("All 10 open candidates are rejected, and Blender is told that none fits."),
  ).toBeTruthy();
  // Noch ist nichts abgeschickt; „Cancel“ führt zurück ins Formular.
  expect(calls(all, OUTCOME)).toHaveLength(0);
  fireEvent.click(question.getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(screen.queryByRole("heading", { name: "None of the candidates fits?" })).toBeNull(),
  );
  expect(calls(all, OUTCOME)).toHaveLength(0);
  expect(screen.getByRole("heading", { name: "None fits" })).toBeTruthy();

  fireEvent.click(dialog().getByRole("button", { name: /Report: none fits/ }));
  const confirm = await screen.findByRole("button", { name: "Yes, none fits" });
  // Der Fokus liegt auf der Bestätigung: Enter genügt.
  expect(document.activeElement).toBe(confirm);
  fireEvent.click(confirm);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(calls(all, OUTCOME)).toHaveLength(1);
  expect(calls(all, OUTCOME)[0]?.body).toEqual({
    outcome: "none",
    reasons: ["detail"],
    note: "Alles zu rund.",
    rejectAll: true,
  });
  await screen.findByText("Reported: none fits.");
  fireEvent.click(await screen.findByRole("link", { name: "Back to the set" }));
  await screen.findByRole("list", { name: "Candidates" });

  // Alle offenen Kandidaten sind verworfen; Favorit und übernommener bleiben.
  await waitFor(() => expect(label(5)).toBe("Candidate 5, Rejected"));
  expect(label(12)).toBe("Candidate 12, Rejected");
  expect(label(3)).toBe("Candidate 3, Favorite");
  expect(label(2)).toBe("Candidate 2, Promoted");
  expect(screen.getByText("1 open · 1 favorited · 10 rejected · 1 promoted")).toBeTruthy();
  const shown = within(await screen.findByRole("region", { name: "Decision on this run" }));
  expect(shown.getByText("None fits")).toBeTruthy();
  expect(shown.getByText("Basis: #3 · Reasons: Level of detail")).toBeTruthy();
  expect(shown.getByText("Alles zu rund.")).toBeTruthy();
}, 30_000);

test("Keiner passt ohne das Kreuz verwirft nichts, und die Rückfrage sagt es", async () => {
  const { calls: all } = await open();
  fireEvent.click(bar().getByRole("button", { name: "None fits …" }));
  await dialog().findByRole("heading", { name: "None fits" });
  fireEvent.click(dialog().getByRole("checkbox", { name: /Reject all 12 open candidates/ }));
  fireEvent.click(dialog().getByRole("button", { name: /Report: none fits/ }));
  expect(
    await screen.findByText("Blender is told that none fits. The marks stay as they are."),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Yes, none fits" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(calls(all, OUTCOME)[0]?.body).toMatchObject({ outcome: "none", rejectAll: false });
  expect(label(5)).toBe("Candidate 5");
});

test("⌘↵ bestätigt, auch in der Notiz: Neuer Lauf geht gleich ab, Keiner passt fragt erst nach", async () => {
  const { calls: all } = await open({ versions: { set1: candidates(FAVORITES) } });
  fireEvent.click(bar().getByRole("button", { name: "New run …" }));
  await dialog().findByRole("heading", { name: "New run" });
  fireEvent.change(note(), { target: { value: "Mehr Rost" } });
  keyDown(note(), { key: "Enter", metaKey: true });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(calls(all, OUTCOME)).toHaveLength(1);

  fireEvent.click(await screen.findByRole("button", { name: "Withdraw" }));
  await waitFor(() => expect(band()).toBeNull());
  fireEvent.click(bar().getByRole("button", { name: "None fits …" }));
  await dialog().findByRole("heading", { name: "None fits" });
  keyDown(note(), { key: "Enter", ctrlKey: true });
  await screen.findByRole("heading", { name: "None of the candidates fits?" });
  expect(calls(all, OUTCOME)).toHaveLength(1); // erst die Rückfrage
});

test("Ohne Favoriten hat ein neuer Lauf keine Richtung, und der Dialog sagt es", async () => {
  await open();
  fireEvent.click(bar().getByRole("button", { name: "New run …" }));
  expect(
    await dialog().findByText("No favorite is marked: Blender gets no direction, only your note."),
  ).toBeTruthy();
  expect(reads()).toBe("Run decision: new run, by @rainer");
});

test("ein archiviertes Set lehnt der Server ab: Die Meldung steht im Dialog, nichts ändert sich", async () => {
  await open({ assets: [{ ...SET, archivedAt: "2026-01-01T00:00:00.000Z" }] });
  fireEvent.click(bar().getByRole("button", { name: "New run …" }));
  await dialog().findByRole("heading", { name: "New run" });
  fireEvent.click(dialog().getByRole("button", { name: /Request new run/ }));
  expect((await dialog().findByRole("alert")).textContent).toBe(
    "This set is archived. Restore it first.",
  );
  expect(band()).toBeNull();
});

test("ein Fehler beim Zurücknehmen bleibt im Band; der Ausgang bleibt", async () => {
  await open({
    outcomes: {
      set1: {
        kind: "none",
        reasons: ["style"],
        note: "",
        basis: [],
        by: null,
        at: "2026-01-01T00:00:00.000Z",
      },
    },
    failing: ["DELETE /candidate-sets/set1/outcome"],
  });
  const shown = within(await screen.findByRole("region", { name: "Decision on this run" }));
  // Der Admin hat entschieden: Ohne Benutzer steht „Admin“ da.
  expect(shown.getByText(/^Admin, /)).toBeTruthy();
  fireEvent.click(shown.getByRole("button", { name: "Withdraw" }));
  expect((await shown.findByRole("alert")).textContent).toBe("Internal server error");
  expect(band()).toBeTruthy();
});

test("Favoriten vergleichen: ab zwei Favoriten ein Link ins Finale, `V` öffnet es; mit weniger ist die Schaltfläche gesperrt", async () => {
  const { router } = await open({ versions: { set1: candidates({ 5: { mark: "favorite" } }) } });
  const compare = bar().getByRole("button", { name: "Compare favorites · 1" });
  expect(compare).toHaveProperty("disabled", true);
  expect(compare.getAttribute("title")).toBe("Mark at least two favorites to compare them.");
  keyDown(document.body, { key: "v" });
  expect(router.state.location.pathname).toBe("/p/space-boys/sets/anchor-run");
  cleanup();

  const second = await open({ versions: { set1: candidates(FAVORITES) } });
  const link = bar().getByRole("link", { name: "Compare favorites · 2" });
  const url = new URL(link.getAttribute("href") ?? "", "http://kiste.test");
  expect(url.pathname).toBe("/p/space-boys/sets/anchor-run/finale");
  expect(url.searchParams.get("c")).toBe("3,11");
  expect(link.getAttribute("aria-keyshortcuts")).toBe("v");
  act(() => {
    keyDown(document.body, { key: "v" });
  });
  await waitFor(() =>
    expect(second.router.state.location.pathname).toBe("/p/space-boys/sets/anchor-run/finale"),
  );
  expect(second.router.state.location.search).toMatchObject({ c: "3,11" });
});

test("Schritte und Herkunft im Kopf: Sichten, Finale, Entscheiden und die Kette „Lauf 0 → #2 → Lauf 1 → #17 → Lauf 2“", async () => {
  const lauf0 = hit("space-boys", "Lauf 0", { id: "set0", kind: "candidate_set" });
  const lauf1 = hit("space-boys", "Lauf 1", { id: "set1", kind: "candidate_set" });
  const lauf2 = hit("space-boys", "Lauf 2", { id: "set2", kind: "candidate_set" });
  const origin = (set: typeof lauf0, number: number) => ({
    assetId: set.id,
    ref: set.ref,
    number,
    name: set.name,
    url: `http://kiste.test/p/space-boys/sets/${set.slug}?c=${number}`,
  });
  const { calls: all } = await open(
    {
      assets: [lauf2, lauf1, lauf0],
      versions: {
        set0: [candidate("set0", 1)],
        set1: [candidate("set1", 1)],
        set2: [
          candidate("set2", 1, { mark: "favorite" }),
          candidate("set2", 2, { mark: "favorite" }),
        ],
      },
      derivedFrom: { set2: [origin(lauf1, 17)], set1: [origin(lauf0, 2)] },
    },
    "/p/space-boys/sets/lauf-2",
  );
  const steps = within(screen.getByRole("list", { name: "Steps of this run" }));
  expect(steps.getByText("Review").closest("li")?.getAttribute("aria-current")).toBe("step");
  expect(steps.getByText("2 of 2 marked")).toBeTruthy();
  // Das Finale ist ein Link (zwei Favoriten), der dritte Schritt noch offen.
  const finale = steps.getByRole("link", { name: /Finale/ });
  expect(
    new URL(finale.getAttribute("href") ?? "", "http://kiste.test").searchParams.get("c"),
  ).toBe("1,2");

  const trail = within(await screen.findByRole("navigation", { name: "Origin of this run" }));
  // Die Pfeile dazwischen sind Zierde; die Kette liest sich: Lauf 0, #2, Lauf 1, #17, Lauf 2.
  await waitFor(() =>
    expect(trail.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Lauf 0",
      "#2",
      "Lauf 1",
      "#17",
      "Lauf 2",
    ]),
  );
  expect(
    trail.getByRole("link", { name: "Candidate 17 of Lauf 1" }).getAttribute("href"),
  ).toContain("/p/space-boys/sets/lauf-1?c=17");
  expect(trail.getByText("Lauf 2").closest("li")?.getAttribute("aria-current")).toBe("page");
  // Eine Anfrage je weitere Stufe: die Vorgänger von Lauf 1 und von Lauf 0 (je ein Kandidat, es zählt nur `derivedFrom`).
  for (const id of ["set1", "set0"]) {
    expect(
      all.filter((c) => c.route === `GET /candidate-sets/${id}` && c.query.get("limit") === "1"),
    ).toHaveLength(1);
  }
});

test("alles dazu gibt es auf Deutsch", async () => {
  const { default: i18n } = await import("i18next");
  await open({ versions: { set1: candidates(FAVORITES) } });
  await i18n.changeLanguage("de");
  try {
    fireEvent.click(await screen.findByRole("button", { name: "Neuer Lauf …" }));
    expect(await dialog().findByRole("heading", { name: "Neuer Lauf" })).toBeTruthy();
    expect(
      dialog().getByText(
        "Noch nichts Passendes, aber eine Richtung: Blender startet neu, ausgehend von den Favoriten #3 #11.",
      ),
    ).toBeTruthy();
    expect(dialog().getByRole("button", { name: "Proportionen" })).toBeTruthy();
    expect(dialog().getByRole("button", { name: "Prompt missverstanden" })).toBeTruthy();
    expect(dialog().getByLabelText("Notiz für Blender (optional)")).toBeTruthy();
    fireEvent.click(dialog().getByRole("button", { name: /Neuen Lauf anfordern/ }));
    const shown = within(
      await screen.findByRole("region", { name: "Entscheidung zu diesem Lauf" }),
    );
    expect(shown.getByText("Neuer Lauf gewünscht")).toBeTruthy();
    expect(shown.getByRole("button", { name: "Zurücknehmen" })).toBeTruthy();
  } finally {
    await i18n.changeLanguage("en");
  }
});

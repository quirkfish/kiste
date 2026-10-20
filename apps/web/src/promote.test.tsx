import type { Candidate } from "@kiste/api";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, expect, test } from "vitest";
import {
  type Call,
  candidate,
  type FakeState,
  fakeServer,
  hit,
  hitNames,
  project,
  renderApp,
  version,
} from "./test-utils";

const SPACE = project("space-boys", { name: "Space Boys" });
const SET = hit("space-boys", "Anchor Run", {
  id: "set1",
  kind: "candidate_set",
  currentVersion: 12,
});
const HULL = hit("space-boys", "Hull", { currentVersion: 1 });
const PATH = "/p/space-boys/sets/anchor-run";

const candidates = (marks: Record<number, Partial<Candidate>> = {}) =>
  Array.from({ length: 12 }, (_, i) =>
    candidate("set1", i + 1, { provenance: { seed: 1000 + i + 1 }, ...marks[i + 1] }),
  );

afterEach(cleanup);

const server = (extra: Partial<FakeState> = {}) =>
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [SET, HULL],
    versions: { set1: candidates(), [HULL.id]: [version(HULL.id, 1)] },
    ...extra,
  });

async function open(extra: Partial<FakeState> = {}) {
  const calls = server(extra);
  const router = renderApp(PATH);
  await screen.findByRole("list", { name: "Candidates" });
  return { calls, router };
}

const press = (target: Element, init: KeyboardEventInit) =>
  fireEvent.keyDown(target, { bubbles: true, cancelable: true, ...init });
const key = (name: string) => press(document.body, { key: name });
const tile = (n: number) => document.querySelector(`li[data-number="${n}"]`) as HTMLElement;
// Direkt im DOM: Rollenabfragen übersehen, was hinter einem offenen Dialog liegt (aria-hidden).
const box = (n: number) => tile(n).querySelector("input[type=checkbox]") as HTMLInputElement;
const label = (n: number) => tile(n).querySelector("a")?.getAttribute("aria-label");
const calls = (all: Call[], route: string) => all.filter((c) => c.route === route);
const PROMOTE = "POST /candidate-sets/set1/promote";
const dialog = () => within(screen.getByRole("dialog"));
/** Die Entscheidungsleiste unten; die Marke „n selected“ steht nur da, solange etwas gewählt ist. */
const decisionBar = () => within(screen.getByRole("region", { name: "Decision" }));
/** Wählt die Kandidaten in dieser Reihenfolge aus (Kästchen der Kacheln). */
const select = (...numbers: number[]) => {
  for (const n of numbers) fireEvent.click(box(n));
};
/** Der Name des Kandidaten in der Liste „Order of the new versions“. */
const order = () =>
  within(screen.getByRole("dialog"))
    .getAllByRole("listitem")
    .map((li) => li.textContent);

// Der erste Test der Datei lädt die Routen-Chunks kalt; auf dem NAS-Runner braucht er dafür mehrere Sekunden.
test("Übernehmen als neues Asset: Name vorbelegt, Reihenfolge der Auswahl, danach Links zum Ziel; das Asset steht in der Liste, das Set nicht", async () => {
  const { calls: all, router } = await open();
  // Tastatur: Leertaste wählt, `p` öffnet den Dialog; die Reihenfolge ist die der Auswahl (3, 1, 2).
  key("ArrowRight");
  key("ArrowRight"); // 3
  key(" ");
  key("ArrowLeft");
  key("ArrowLeft"); // 1
  key(" ");
  key("ArrowRight"); // 2
  key(" ");
  expect(key("p")).toBe(false);

  const title = await screen.findByRole("heading", { name: "Promote 3 candidates" });
  expect(title).toBeTruthy();
  // Der Vorschlag ist der Name des Sets, ohne Kandidatennummer (#117), und das Feld hat den Fokus.
  const name = dialog().getByLabelText("Name of the new asset") as HTMLInputElement;
  expect(name.value).toBe("Anchor Run");
  expect(document.activeElement).toBe(name);
  expect(dialog().getByRole("radio", { name: "New asset" })).toHaveProperty("checked", true);
  expect(order()).toEqual(["Candidate 3", "Candidate 1", "Candidate 2"]);
  expect(dialog().getByText(/last one becomes the current version/)).toBeTruthy();

  fireEvent.change(name, { target: { value: "Anchor Final" } });
  fireEvent.submit(name.closest("form") as HTMLFormElement);
  await dialog().findByRole("heading", { name: "Promoted 3 candidates" });
  expect(calls(all, PROMOTE)).toHaveLength(1);
  expect(calls(all, PROMOTE)[0]?.body).toEqual({
    ids: ["set1-v3", "set1-v1", "set1-v2"],
    target: { kind: "new-asset", name: "Anchor Final" },
  });
  // Links zum Ziel und zu den neuen Versionen.
  expect(dialog().getByRole("link", { name: "Open Anchor Final" }).getAttribute("href")).toBe(
    "/p/space-boys/a/anchor-final",
  );
  const versions = within(dialog().getByRole("list", { name: "New versions" })).getAllByRole(
    "link",
  );
  expect(versions.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
    ["Version 1", "/p/space-boys/a/anchor-final?v=1"],
    ["Version 2", "/p/space-boys/a/anchor-final?v=2"],
    ["Version 3", "/p/space-boys/a/anchor-final?v=3"],
  ]);

  // Die Auswahl ist verbraucht; die Kacheln zeigen die Übernahme und sind nicht mehr wählbar.
  fireEvent.click(dialog().getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(decisionBar().queryByText(/ selected/)).toBeNull();
  await waitFor(() => expect(label(3)).toBe("Candidate 3, Promoted"));
  for (const n of [1, 2, 3]) expect(box(n).disabled).toBe(true);
  expect(box(4).disabled).toBe(false);

  // In der Asset-Liste steht das neue Asset, das Set nicht.
  await act(() => router.navigate({ to: "/p/$project", params: { project: "space-boys" } }));
  await waitFor(() => expect(hitNames()).toContain("Anchor Final"));
  expect(hitNames()).toContain("Hull");
  expect(hitNames()).not.toContain("Anchor Run");
}, 30_000);

test("die Schaltfläche der Auswahl öffnet denselben Dialog; Abbrechen und Esc schließen, die Auswahl bleibt", async () => {
  await open();
  select(5, 6);
  fireEvent.click(decisionBar().getByRole("button", { name: "Promote" }));
  const first = await screen.findByRole("heading", { name: "Promote 2 candidates" });
  expect(first).toBeTruthy();
  expect(dialog().getByLabelText("Name of the new asset")).toHaveProperty("value", "Anchor Run");

  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(box(5).checked).toBe(true);

  key("p");
  await screen.findByRole("dialog");
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(box(6).checked).toBe(true);
  // Ohne Auswahl gibt es weder Schaltfläche noch Kürzel.
  fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
  key("p");
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("ein leerer Name sperrt „Promote“", async () => {
  await open();
  select(2);
  key("p");
  const submit = (await screen.findByRole("button", { name: "Promote" })) as HTMLButtonElement;
  expect(submit.disabled).toBe(false);
  fireEvent.change(dialog().getByLabelText("Name of the new asset"), { target: { value: "  " } });
  expect(submit.disabled).toBe(true);
});

test("neue Version von …: Suche nur unter den Assets des Projekts, Auswahl, danach Links", async () => {
  const other = hit("space-boys", "Anchor Hull", { currentVersion: 1 });
  const { calls: all } = await open({
    assets: [SET, HULL, other],
    versions: {
      set1: candidates(),
      [HULL.id]: [version(HULL.id, 1)],
      [other.id]: [version(other.id, 1)],
    },
  });
  select(9, 4);
  key("p");
  await screen.findByRole("dialog");
  fireEvent.click(dialog().getByRole("radio", { name: "New version of an existing asset" }));
  // Ohne Suchbegriff: die neuesten Assets des Projekts, das Set nicht darunter.
  const results = await dialog().findByRole("group", { name: "Matching assets" });
  expect(
    within(results)
      .getAllByRole("radio")
      .map((r) => r.closest("label")?.textContent),
  ).toEqual(["HullImage", "Anchor HullImage"]);
  const search = calls(all, "GET /search").at(-1)?.query;
  expect(Object.fromEntries(search ?? [])).toMatchObject({
    project: "space-boys",
    kind: "asset",
    sort: "created",
    limit: "8",
  });

  const submit = dialog().getByRole("button", { name: "Promote" }) as HTMLButtonElement;
  expect(submit.disabled).toBe(true); // erst nach der Wahl
  fireEvent.change(dialog().getByLabelText("Search assets in this project"), {
    target: { value: "anchor" },
  });
  await waitFor(() =>
    expect(Object.fromEntries(calls(all, "GET /search").at(-1)?.query ?? [])).toMatchObject({
      q: "anchor",
      kind: "asset",
      sort: "relevance",
    }),
  );
  fireEvent.click(await dialog().findByRole("radio", { name: /Anchor Hull/ }));
  expect(submit.disabled).toBe(false);
  expect(dialog().getByText("Selected: Anchor Hull")).toBeTruthy();
  // Die Wahl bleibt stehen (und sichtbar), auch wenn eine neue Suche das Asset nicht mehr findet.
  fireEvent.change(dialog().getByLabelText("Search assets in this project"), {
    target: { value: "zzz" },
  });
  expect(await dialog().findByText("No matching assets in this project.")).toBeTruthy();
  expect(dialog().getByText("Selected: Anchor Hull")).toBeTruthy();
  expect(submit.disabled).toBe(false);
  fireEvent.click(submit);

  await dialog().findByRole("heading", { name: "Promoted 2 candidates" });
  expect(calls(all, PROMOTE)[0]?.body).toEqual({
    ids: ["set1-v9", "set1-v4"],
    target: { kind: "new-version", assetId: other.id },
  });
  expect(dialog().getByRole("link", { name: "Open Anchor Hull" }).getAttribute("href")).toBe(
    "/p/space-boys/a/anchor-hull",
  );
  // Die neuen Versionen folgen den vorhandenen: 2 und 3.
  expect(
    within(dialog().getByRole("list", { name: "New versions" }))
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["Version 2", "Version 3"]);
});

test("neue Version von …: ohne passendes Asset steht ein Hinweis da", async () => {
  await open({ assets: [SET], versions: { set1: candidates() } });
  select(1);
  key("p");
  await screen.findByRole("dialog");
  fireEvent.click(dialog().getByRole("radio", { name: "New version of an existing asset" }));
  expect(await dialog().findByText("No matching assets in this project.")).toBeTruthy();
});

test("409: Hat jemand einen Kandidaten schon übernommen, meldet der Dialog es, schließt ihn aus und zeigt es in den Kacheln", async () => {
  const { calls: all } = await open();
  select(2, 3);
  // Eine andere Person übernimmt Kandidat 3, während der Dialog offen ist (am Server vorbei an dieser Ansicht).
  await fetch(`${window.location.origin}/api/v1/candidate-sets/set1/promote`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ids: ["set1-v3"], target: { kind: "new-asset", name: "Anker" } }),
  });
  key("p");
  await screen.findByRole("dialog");
  expect(order()).toEqual(["Candidate 2", "Candidate 3"]);
  fireEvent.submit(
    dialog().getByLabelText("Name of the new asset").closest("form") as HTMLFormElement,
  );

  const alert = await dialog().findByRole("alert");
  expect(alert.textContent).toBe(
    "A candidate was already promoted, or an asset with this name already exists. The overview has been refreshed.",
  );
  // Die Ansicht lädt neu: Kandidat 3 ist übernommen und fällt aus dem Dialog und der Auswahl.
  await waitFor(() => expect(order()).toEqual(["Candidate 2"]));
  expect(dialog().getByRole("heading", { name: "Promote 1 candidate" })).toBeTruthy();
  expect(label(3)).toBe("Candidate 3, Promoted");
  expect(box(3).checked).toBe(false);
  expect(box(3).disabled).toBe(true);
  expect(calls(all, PROMOTE)).toHaveLength(2); // die Anfrage der anderen Person und die eigene

  // Ein neuer Anlauf mit dem Rest gelingt.
  fireEvent.change(dialog().getByLabelText("Name of the new asset"), {
    target: { value: "Anker 2" },
  });
  fireEvent.submit(
    dialog().getByLabelText("Name of the new asset").closest("form") as HTMLFormElement,
  );
  await dialog().findByRole("heading", { name: "Promoted 1 candidate" });
});

test("ein Name, den es schon gibt, ist kein Fehler: Das neue Asset bekommt wie am Server einen freien Slug", async () => {
  await open();
  select(2);
  key("p");
  await screen.findByRole("dialog");
  const name = dialog().getByLabelText("Name of the new asset");
  fireEvent.change(name, { target: { value: "Hull" } }); // Es gibt schon ein Asset „Hull“.
  fireEvent.submit(name.closest("form") as HTMLFormElement);
  await dialog().findByRole("heading", { name: "Promoted 1 candidate" });
  expect(dialog().getByRole("link", { name: "Open Hull" }).getAttribute("href")).toBe(
    "/p/space-boys/a/hull-2",
  );
});

test("jeder andere Fehler des Servers steht übersetzt im Dialog", async () => {
  await open({ failing: [PROMOTE] });
  select(2);
  key("p");
  await screen.findByRole("dialog");
  fireEvent.submit(
    dialog().getByLabelText("Name of the new asset").closest("form") as HTMLFormElement,
  );
  expect((await dialog().findByRole("alert")).textContent).toBe("Internal server error");
});

test("der Vorschlag für „Anker, Lauf 1“ ist „Anker“ und bei mehreren Kandidaten derselbe (#117)", async () => {
  const run = hit("space-boys", "Anker, Lauf 1", {
    id: "set2",
    kind: "candidate_set",
    currentVersion: 3,
  });
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [run],
    versions: { set2: [1, 2, 3].map((n) => candidate("set2", n)) },
  });
  renderApp("/p/space-boys/sets/anker-lauf-1");
  await screen.findByRole("list", { name: "Candidates" });
  fireEvent.click(box(1));
  fireEvent.click(box(3));
  key("p");
  await screen.findByRole("heading", { name: "Promote 2 candidates" });
  const name = dialog().getByLabelText("Name of the new asset") as HTMLInputElement;
  expect(name.value).toBe("Anker");
  // Im Feld bearbeitbar: Der Text ist markiert, Tippen ersetzt ihn.
  expect(document.activeElement).toBe(name);
  expect([name.selectionStart, name.selectionEnd]).toEqual([0, "Anker".length]);
});

test("jede Übernahme trägt einen Idempotency-Key: derselbe bei einer Wiederholung mit demselben Inhalt, ein neuer bei anderem Namen", async () => {
  const failing = [PROMOTE];
  const { calls: all } = await open({ failing });
  select(2);
  key("p");
  await screen.findByRole("dialog");
  const name = dialog().getByLabelText("Name of the new asset");
  const send = async (nth: number) => {
    fireEvent.submit(name.closest("form") as HTMLFormElement);
    await waitFor(() => expect(calls(all, PROMOTE)).toHaveLength(nth));
    await dialog().findByRole("alert");
  };
  await send(1);
  await send(2); // dieselbe Wahl noch einmal
  fireEvent.change(name, { target: { value: "Anchor Final" } });
  await send(3);
  const keys = calls(all, PROMOTE).map((c) => c.headers.get("idempotency-key"));
  expect(keys[0]).toMatch(/^[0-9a-f]{32}$/);
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).not.toBe(keys[0]);
  // Gelingt es, ist der Vorgang erledigt.
  failing.length = 0;
  fireEvent.submit(name.closest("form") as HTMLFormElement);
  await dialog().findByRole("heading", { name: "Promoted 1 candidate" });
  expect(calls(all, PROMOTE).at(-1)?.headers.get("idempotency-key")).toBe(keys[2]);
});

test("im Dialog lösen Tasten keine Kürzel der Ansicht aus", async () => {
  const { calls: all } = await open();
  select(2);
  key("p");
  await screen.findByRole("dialog");
  const name = dialog().getByLabelText("Name of the new asset");
  for (const k of ["f", "x", " ", "ArrowLeft", "ArrowRight", "Enter", "p"]) {
    expect(press(name, { key: k }), k).toBe(true);
  }
  // Auch auf den Schaltflächen und Auswahlknöpfen im Dialog: Der Dialog sperrt die Kürzel der Seite dahinter.
  for (const k of ["f", "x", "ArrowRight"]) {
    press(dialog().getByRole("radio", { name: "New asset" }), { key: k });
    press(dialog().getByRole("button", { name: "Cancel" }), { key: k });
  }
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(calls(all, "PATCH /candidate-sets/set1/candidates")).toHaveLength(0);
  expect(document.querySelector('li[aria-current="true"]')?.getAttribute("data-number")).toBe("1");
});

test("der Dialog ist auch auf Deutsch vollständig", async () => {
  await open();
  await i18n.changeLanguage("de");
  try {
    key("ArrowRight");
    key(" ");
    key("p");
    await screen.findByRole("heading", { name: "1 Kandidat übernehmen" });
    expect(dialog().getByRole("radio", { name: "Neues Asset" })).toBeTruthy();
    expect(
      dialog().getByRole("radio", { name: "Neue Version eines bestehenden Assets" }),
    ).toBeTruthy();
    expect(dialog().getByLabelText("Name des neuen Assets")).toHaveProperty("value", "Anchor Run");
    expect(dialog().getByText("Reihenfolge der neuen Versionen")).toBeTruthy();
    fireEvent.submit(
      dialog().getByLabelText("Name des neuen Assets").closest("form") as HTMLFormElement,
    );
    await dialog().findByRole("heading", { name: "1 Kandidat übernommen" });
    expect(dialog().getByRole("link", { name: "Anchor Run öffnen" })).toBeTruthy();
  } finally {
    await i18n.changeLanguage("en");
  }
});

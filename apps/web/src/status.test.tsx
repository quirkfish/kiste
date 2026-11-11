import type { StatusChange } from "@kiste/api";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, expect, test } from "vitest";
import {
  type Call,
  comment,
  type FakeState,
  fakeServer,
  hit,
  hitNames,
  hitRow,
  inboxEntry,
  project,
  renderApp,
  statusChange,
  version,
} from "./test-utils";

const SPACE = project("space-boys", { name: "Space Boys" });
const HULL = hit("space-boys", "Hull", { currentVersion: 2 });
const V1 = version(HULL.id, 1, { note: "first sketch" });
const V2 = version(HULL.id, 2, { note: "with texture" });

const RAINER = { id: "u1", handle: "rainer", name: "Rainer", kind: "human" } as const;
const ANNA = { id: "u3", handle: "anna", name: "Anna Schmidt", kind: "human" } as const;
const COMFY = { id: "u2", handle: "comfy-bot", name: "ComfyUI Bot", kind: "agent" } as const;

const statusRoute = (n: number) => `POST /assets/${HULL.id}/versions/${n}/status`;
const historyRoute = `GET /assets/${HULL.id}/status-history`;

// Version 1 wurde verworfen (Anna, mit Begründung) und dann zur Prüfung gegeben (ohne); Version 2 freigegeben (Rainer).
const S1 = statusChange(HULL.id, "s1", {
  version: 1,
  from: "draft",
  to: "rejected",
  reason: "Zu dunkel,\nbitte heller",
  actor: ANNA,
  createdAt: "2026-01-03T10:30:00.000Z",
});
const S2 = statusChange(HULL.id, "s2", {
  version: 1,
  from: "rejected",
  to: "review",
  reason: null,
  actor: COMFY,
  createdAt: "2026-01-03T11:30:00.000Z",
});
const S3 = statusChange(HULL.id, "s3", {
  version: 2,
  from: "draft",
  to: "approved",
  reason: "Sieht gut aus",
  actor: RAINER,
  createdAt: "2026-01-04T10:15:00.000Z",
});
const S4 = statusChange(HULL.id, "s4", {
  version: 2,
  from: "approved",
  to: "review",
  reason: "Doch noch einmal prüfen",
  actor: null,
  createdAt: "2026-01-04T12:00:00.000Z",
});
const CHANGES: StatusChange[] = [S1, S2, S3, S4];

// Kommentare als Fixpunkte der Zeitleiste: Version 2 hat zwei offene Threads, zwischen denen S3 liegt.
const C1 = comment(HULL.id, "c1", {
  version: 1,
  author: ANNA,
  body: "Erster Eindruck",
  createdAt: "2026-01-03T10:00:00.000Z",
});
const C3 = comment(HULL.id, "c3", {
  version: 2,
  author: RAINER,
  body: "Textur sieht gut aus.",
  createdAt: "2026-01-04T10:00:00.000Z",
});
const C6 = comment(HULL.id, "c6", {
  version: 2,
  author: ANNA,
  body: "Kante links prüfen",
  createdAt: "2026-01-04T10:30:00.000Z",
});

afterEach(cleanup);

const server = (extra: Partial<FakeState> = {}) =>
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [HULL],
    versions: { [HULL.id]: [V1, V2] },
    users: [ANNA, COMFY, RAINER],
    ...extra,
  });

const main = async () => within(await screen.findByRole("main"));
/** Öffnet die Detailseite und wartet, bis Versionen und Kommentare geladen sind. */
async function open(path = "/p/space-boys/a/hull", extra: Partial<FakeState> = {}) {
  const calls = server(extra);
  const router = renderApp(path);
  const page = await main();
  await page.findByRole("heading", { name: "Hull", level: 1 });
  const versions = within(await page.findByRole("region", { name: "Versions" }));
  const comments = within(await page.findByRole("region", { name: "Comments" }));
  await waitFor(() => expect(comments.queryByRole("status", { name: "Loading …" })).toBeNull());
  return { calls, router, page, versions, comments };
}
const group = (page: ReturnType<typeof within>, number = 2) =>
  within(page.getByRole("group", { name: `Status of version ${number}` }));
const press = (target: Element, init: KeyboardEventInit) =>
  fireEvent.keyDown(target, { bubbles: true, cancelable: true, ...init });
const calls = (all: Call[], route: string) => all.filter((c) => c.route === route);
const posted = (all: Call[]) => calls(all, statusRoute(2)).map((c) => c.body);
/** Die Versionsliste im Versions-Panel: der Eintrag (`li`) zu dieser Versionsnummer. */
const versionItem = (versions: ReturnType<typeof within>, number: number) =>
  within(
    versions
      .getByRole("link", { name: `Version ${number}`, exact: true })
      .closest("li") as HTMLElement,
  );
/** Beschriftung ohne die Taste (`<kbd>`), die am Desktop daneben steht. */
const label = (button: HTMLElement) => {
  const copy = button.cloneNode(true) as HTMLElement;
  copy.querySelector("kbd")?.remove();
  return copy.textContent;
};
const buttonNames = (scope: ReturnType<typeof within>) => scope.getAllByRole("button").map(label);

// Der erste Test der Datei lädt die Routen-Chunks kalt; auf dem NAS-Runner (viel langsamer, alle Dateien parallel)
// braucht er dafür mehrere Sekunden. Darum ein großzügiges Timeout; die 5 s des Standards bleiben für alle anderen.
test("Aktionen im Kopf: alle außer der, die den jetzigen Status setzen würde", async () => {
  const { page } = await open();
  expect(buttonNames(group(page))).toEqual(["To review", "Approve", "Reject"]);
  // Die Schaltflächen sagen ihre Kürzel an; die Taste selbst steht nicht im Namen.
  expect(
    group(page).getByRole("button", { name: "Approve" }).getAttribute("aria-keyshortcuts"),
  ).toBe("a");
  expect(
    group(page).getByRole("button", { name: "Reject" }).getAttribute("aria-keyshortcuts"),
  ).toBe("r");
  expect(
    group(page).getByRole("button", { name: "To review" }).getAttribute("aria-keyshortcuts"),
  ).toBeNull();
}, 30_000);

test("Aktionen gelten für die angezeigte Version: Version 1 über die Adresse", async () => {
  const { page, calls: all } = await open("/p/space-boys/a/hull?v=1");
  expect(page.queryByRole("group", { name: "Status of version 2" })).toBeNull();
  fireEvent.click(group(page, 1).getByRole("button", { name: "To review" }));
  await waitFor(() => expect(calls(all, statusRoute(1))).toHaveLength(1));
  expect(calls(all, statusRoute(1))[0]?.body).toEqual({ status: "review" });
  expect(calls(all, statusRoute(2))).toHaveLength(0);
});

test("Freigeben wirkt sofort: Status, Schaltflächen, Verlauf und Liste folgen ohne Neuladen", async () => {
  const { page, versions, calls: all } = await open();
  const approve = group(page).getByRole("button", { name: "Approve" });
  approve.focus();
  fireEvent.click(approve);

  // Ohne Dialog, ohne Begründung; die Schaltfläche des neuen Status entfällt.
  await waitFor(() => expect(group(page).queryByRole("button", { name: "Approve" })).toBeNull());
  expect(calls(all, statusRoute(2))[0]?.body).toEqual({ status: "approved" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(buttonNames(group(page))).toEqual(["To review", "Reject"]);
  // Das Statusabzeichen der Version in der Liste und der Verlauf sind aktuell.
  await waitFor(() =>
    expect(
      within(
        versionItem(versions, 2)
          .getByText("Status history (1 change)")
          .closest("details") as HTMLElement,
      ).getByText("Draft"),
    ).toBeTruthy(),
  );
  expect(
    within(
      versionItem(versions, 2)
        .getByText("Status history (1 change)")
        .closest("details") as HTMLElement,
    ).getByText("Approved"),
  ).toBeTruthy();
  // Der Verlauf wurde neu geholt (einmal beim Laden, einmal danach), nicht je Panel.
  await waitFor(() => expect(calls(all, historyRoute).length).toBe(2));

  // Der Fokus lag auf der verschwundenen Schaltfläche: Er geht auf die Gruppe, und ein Statustext sagt es an.
  await waitFor(() =>
    expect(document.activeElement).toBe(page.getByRole("group", { name: "Status of version 2" })),
  );
  expect(page.getByText("Version 2 is now: Approved.").getAttribute("aria-live")).toBe("polite");

  // In der Projektliste steht der neue Status am Asset.
  fireEvent.click(page.getByRole("link", { name: "Space Boys" }));
  await waitFor(() => expect(hitNames()).toEqual(["Hull"]));
  expect(hitRow("Hull").getByText("Approved")).toBeTruthy();
});

test("zur Prüfung geben und zurück: jede Aktion bleibt verfügbar, gleicher Status wird nicht angeboten", async () => {
  const { page, calls: all } = await open();
  fireEvent.click(group(page).getByRole("button", { name: "To review" }));
  await waitFor(() => expect(group(page).queryByRole("button", { name: "To review" })).toBeNull());
  expect(buttonNames(group(page))).toEqual(["Approve", "Reject"]);
  fireEvent.click(group(page).getByRole("button", { name: "Approve" }));
  await waitFor(() => expect(group(page).queryByRole("button", { name: "Approve" })).toBeNull());
  expect(buttonNames(group(page))).toEqual(["To review", "Reject"]);
  expect(calls(all, statusRoute(2)).map((c) => c.body)).toEqual([
    { status: "review" },
    { status: "approved" },
  ]);
});

test("Verwerfen: Dialog mit Begründung; danach steht sie als Eintrag in der Zeitleiste und im Verlauf", async () => {
  const { page, versions, comments, calls: all } = await open();
  fireEvent.click(group(page).getByRole("button", { name: "Reject" }));

  const dialog = within(await screen.findByRole("dialog", { name: "Reject version 2" }));
  const reason = dialog.getByLabelText("Reason (optional)") as HTMLTextAreaElement;
  expect(reason.maxLength).toBe(2000);
  expect(dialog.getByText("At most 2000 characters.")).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(reason));
  fireEvent.change(reason, { target: { value: "  Zu dunkel\nund zu eckig  " } });
  fireEvent.click(dialog.getByRole("button", { name: "Reject" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(calls(all, statusRoute(2))[0]?.body).toEqual({
    status: "rejected",
    reason: "Zu dunkel\nund zu eckig",
  });
  // Eigener Eintrag in der Zeitleiste der Kommentare: Urheber, neuer Status, Zeit, Begründung; kein Kommentar.
  const entry = within((await comments.findByText(/Zu dunkel/)).closest("li") as HTMLElement);
  expect(entry.getByText("Rainer")).toBeTruthy();
  expect(entry.getByText("set the status to")).toBeTruthy();
  expect(entry.getByText("Rejected")).toBeTruthy();
  expect(entry.getByText(/2026/).tagName).toBe("TIME");
  expect(entry.queryAllByRole("button")).toHaveLength(0);
  expect(comments.getByText(/No comments on version 2 yet/)).toBeTruthy();
  // Im Verlauf der Version steht derselbe Wechsel.
  const history = versionItem(versions, 2);
  fireEvent.click(history.getByText("Status history (1 change)"));
  expect(history.getByText(/Zu dunkel/)).toBeTruthy();
  expect(history.getByText("Draft")).toBeTruthy();
  expect(
    within(history.getByText(/Zu dunkel/).closest("details") as HTMLElement).getByText("Rejected"),
  ).toBeTruthy();
});

test("Verwerfen ohne Begründung: kein Feld `reason`, kein Eintrag in der Zeitleiste, aber im Verlauf", async () => {
  const { page, versions, comments, calls: all } = await open();
  fireEvent.click(group(page).getByRole("button", { name: "Reject" }));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Reason (optional)"), { target: { value: "   " } });
  fireEvent.click(dialog.getByRole("button", { name: "Reject" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  expect(calls(all, statusRoute(2))[0]?.body).toEqual({ status: "rejected" });
  await versionItem(versions, 2).findByText("Status history (1 change)");
  expect(comments.queryByText("set the status to")).toBeNull();
  // Der Fokus geht nach dem Schließen auf die Gruppe (der Verwerfen-Knopf ist weg).
  await waitFor(() =>
    expect(document.activeElement).toBe(page.getByRole("group", { name: "Status of version 2" })),
  );
});

test("Abbrechen und Esc schließen den Dialog, ohne etwas zu senden; der Fokus kehrt zum Knopf zurück", async () => {
  const { page, calls: all } = await open();
  const reject = group(page).getByRole("button", { name: "Reject" });
  reject.focus();
  fireEvent.click(reject);
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Reason (optional)"), { target: { value: "halb" } });
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(reject));

  // Beim nächsten Öffnen ist das Feld leer; Esc schließt ebenso.
  fireEvent.click(reject);
  const again = within(await screen.findByRole("dialog"));
  expect((again.getByLabelText("Reason (optional)") as HTMLTextAreaElement).value).toBe("");
  press(screen.getByRole("dialog"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(calls(all, statusRoute(2))).toHaveLength(0);
});

test("scheitert die Änderung, steht die Meldung beim Knopf bzw. im Dialog und nichts ändert sich", async () => {
  const { page } = await open("/p/space-boys/a/hull", { failing: [statusRoute(2)] });
  fireEvent.click(group(page).getByRole("button", { name: "Approve" }));
  expect((await page.findByRole("alert")).textContent).toBe("Internal server error");
  expect(buttonNames(group(page))).toEqual(["To review", "Approve", "Reject"]);

  fireEvent.click(group(page).getByRole("button", { name: "Reject" }));
  const dialog = within(await screen.findByRole("dialog"));
  // Ein neuer Anlauf beginnt ohne die Meldung des vorigen.
  expect(dialog.queryByRole("alert")).toBeNull();
  fireEvent.change(dialog.getByLabelText("Reason (optional)"), { target: { value: "Grund" } });
  fireEvent.click(dialog.getByRole("button", { name: "Reject" }));
  expect((await dialog.findByRole("alert")).textContent).toBe("Internal server error");
  // Der Dialog bleibt mit dem Text offen; die Meldung steht nicht doppelt hinter ihm.
  expect((dialog.getByLabelText("Reason (optional)") as HTMLTextAreaElement).value).toBe("Grund");
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  // Abbrechen lässt keine Meldung zurück.
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByRole("alert")).toBeNull();
});

// Zwei Menschen haben Version 2 in Prüfung offen; Anna verwirft zuerst, die Ansicht des Tests ist dann veraltet.
const IN_REVIEW = { ...HULL, status: "review" as const };
const V2_REVIEW = { ...V2, status: "review" as const };
type Elsewhere = NonNullable<FakeState["decidedElsewhere"]>[string];
const elsewhere = (change: Partial<Elsewhere> = {}): Partial<FakeState> => ({
  assets: [IN_REVIEW],
  versions: { [HULL.id]: [V1, V2_REVIEW] },
  decidedElsewhere: {
    [`${HULL.id}/2`]: {
      to: "rejected",
      reason: "Zu dunkel,\nbitte heller",
      actor: ANNA,
      ...change,
    },
  },
});
const ALREADY = "This version has already been rejected. Your text was not saved.";
const lines = (alert: HTMLElement) => Array.from(alert.querySelectorAll("p"), (p) => p.textContent);

/** Verwirft Version 2 im Dialog am Kopf der Seite mit dieser Begründung und liefert den Dialog. */
async function rejectWith(page: ReturnType<typeof within>, reason: string) {
  fireEvent.click(group(page).getByRole("button", { name: "Reject" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Reject version 2" }));
  fireEvent.change(dialog.getByLabelText("Reason (optional)"), { target: { value: reason } });
  fireEvent.click(dialog.getByRole("button", { name: "Reject" }));
  return dialog;
}

test("schon verworfen (409 already_rejected): Satz und bestehende Begründung samt Urheber im Dialog; danach der echte Stand", async () => {
  const { page, calls: all } = await open("/p/space-boys/a/hull", elsewhere());
  const dialog = await rejectWith(page, "Falsche Farbe");

  const alert = await dialog.findByRole("alert");
  expect(lines(alert)).toEqual([ALREADY, "Reason given by Anna Schmidt: Zu dunkel,\nbitte heller"]);
  // Der Zeitpunkt der bestehenden Verwerfung steht als `title`.
  expect(alert.querySelectorAll("p")[1]?.getAttribute("title")).toMatch(/2026/);
  expect(alert.textContent).not.toContain("Unknown error");
  expect(alert.textContent).not.toContain("already set up");
  expect(posted(all)).toEqual([{ status: "rejected", reason: "Falsche Farbe" }]);

  // Die Seite frischt auf, der Dialog bleibt offen, und der Text steht noch im Feld.
  await waitFor(() => expect(calls(all, historyRoute).length).toBe(2));
  expect(screen.getByRole("dialog", { name: "Reject version 2" })).toBeTruthy();
  expect((dialog.getByLabelText("Reason (optional)") as HTMLTextAreaElement).value).toBe(
    "Falsche Farbe",
  );
  expect(screen.getAllByRole("alert")).toHaveLength(1);

  // Geschlossen: Die Version ist verworfen, „Verwerfen“ fehlt, keine Meldung bleibt zurück.
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(buttonNames(group(page))).toEqual(["To review", "Approve"]));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("schon verworfen ohne Begründung, ohne oder mit unbekannter Form von `details`: nur der erste Satz", async () => {
  const cases: Partial<Elsewhere>[] = [
    { reason: null },
    { details: undefined },
    { details: null },
    { details: "Zu dunkel" },
    { details: { reason: 42 } },
    { details: { reason: "Zu dunkel", by: "anna" } },
  ];
  for (const change of cases) {
    const { page } = await open("/p/space-boys/a/hull", elsewhere(change));
    const alert = await (await rejectWith(page, "Falsche Farbe")).findByRole("alert");
    expect(alert.textContent, JSON.stringify(change)).toBe(ALREADY);
    cleanup();
  }
});

test("schon verworfen vom Admin-Token mit Begründung: das Admin-Token steht als Urheber da", async () => {
  const { page } = await open("/p/space-boys/a/hull", elsewhere({ actor: null }));
  const alert = await (await rejectWith(page, "Falsche Farbe")).findByRole("alert");
  expect(lines(alert)[1]).toBe("Reason given by Admin token: Zu dunkel,\nbitte heller");
});

test("schon verworfen mit gleicher Begründung: kein Fehler, der Dialog schließt (sicheres Wiederholen)", async () => {
  const { page } = await open("/p/space-boys/a/hull", elsewhere({ reason: "Zu dunkel" }));
  await rejectWith(page, "  Zu dunkel ");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByRole("alert")).toBeNull();
  await waitFor(() => expect(buttonNames(group(page))).toEqual(["To review", "Approve"]));
});

test("schon verworfen in der Leiste des Eingangs: Satz und bestehende Begründung im Dialog", async () => {
  // Die Erwähnung hält den Eintrag in der Liste, auch wenn `fix_reported` mit der Verwerfung entfällt.
  const entry = inboxEntry("space-boys", "Hull", {
    currentVersion: 2,
    reasons: ["fix_reported", "mentioned"],
  });
  const all = server({ ...elsewhere(), inbox: { me: [entry], agents: [] } });
  renderApp("/");
  await screen.findByRole("heading", { name: "Hull", level: 2 });
  const bar = within(await screen.findByRole("group", { name: "Decision" }));
  fireEvent.click(bar.getByRole("button", { name: "Reject" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Reject version 2" }));
  fireEvent.change(dialog.getByLabelText("Reason (optional)"), {
    target: { value: "Falsche Farbe" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Reject" }));

  const alert = await dialog.findByRole("alert");
  expect(lines(alert)).toEqual([ALREADY, "Reason given by Anna Schmidt: Zu dunkel,\nbitte heller"]);
  expect(posted(all)).toEqual([{ status: "rejected", reason: "Falsche Farbe" }]);
  expect((dialog.getByLabelText("Reason (optional)") as HTMLTextAreaElement).value).toBe(
    "Falsche Farbe",
  );

  // Geschlossen: In der Leiste fehlt „Verwerfen“ (die Version ist verworfen), keine Meldung bleibt.
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() =>
    expect(
      within(screen.getByRole("group", { name: "Decision" })).queryByRole("button", {
        name: "Reject",
      }),
    ).toBeNull(),
  );
  expect(screen.queryByRole("alert")).toBeNull();
});

test("Leiste im Eingang: ein anderer Fehler bleibt ein Satz wie bisher", async () => {
  const entry = inboxEntry("space-boys", "Hull", { currentVersion: 2 });
  server({ ...elsewhere(), inbox: { me: [entry], agents: [] }, failing: [statusRoute(2)] });
  renderApp("/");
  const bar = within(await screen.findByRole("group", { name: "Decision" }));
  fireEvent.click(bar.getByRole("button", { name: "Approve" }));
  expect((await bar.findByRole("alert")).textContent).toBe("Internal server error");
});

test("Deutsch: der Hinweis auf die bestehende Verwerfung ist übersetzt", async () => {
  await i18n.changeLanguage("de");
  try {
    server(elsewhere());
    renderApp("/p/space-boys/a/hull");
    const page = await main();
    await page.findByRole("heading", { name: "Hull", level: 1 });
    const actions = within(await page.findByRole("group", { name: "Status von Version 2" }));
    fireEvent.click(actions.getByRole("button", { name: "Verwerfen" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Version 2 verwerfen" }));
    fireEvent.change(dialog.getByLabelText("Begründung (optional)"), {
      target: { value: "Falsche Farbe" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Verwerfen" }));
    expect(lines(await dialog.findByRole("alert"))).toEqual([
      "Diese Version wurde schon verworfen. Dein Text wurde nicht gespeichert.",
      "Begründung von Anna Schmidt: Zu dunkel,\nbitte heller",
    ]);
  } finally {
    await i18n.changeLanguage("en");
  }
});

test("Verlauf im Versions-Panel: je Version eingeklappt, mit Akteur, Zeit, Wechsel und Begründung", async () => {
  const { versions, calls: all } = await open("/p/space-boys/a/hull", { statusChanges: CHANGES });

  const one = versionItem(versions, 1);
  const summary = one.getByText("Status history (2 changes)");
  const details = summary.closest("details") as HTMLDetailsElement;
  expect(details.open).toBe(false);
  fireEvent.click(summary);
  expect(details.open).toBe(true);
  const [first, second] = within(details).getAllByRole("listitem");
  // Wechsel zu „verworfen“ mit Begründung (Zeilenumbruch bleibt), Akteur mit Art für Screenreader, Zeit.
  expect(within(first as HTMLElement).getByText("Draft")).toBeTruthy();
  expect(within(first as HTMLElement).getByText("to")).toBeTruthy(); // nur für Screenreader
  expect(within(first as HTMLElement).getByText("Rejected")).toBeTruthy();
  expect(within(first as HTMLElement).getByText("Anna Schmidt")).toBeTruthy();
  expect(within(first as HTMLElement).getByText("(Person)")).toBeTruthy();
  expect(within(first as HTMLElement).getByText(/2026/).tagName).toBe("TIME");
  expect(within(first as HTMLElement).getByText(/Zu dunkel/).textContent).toBe(
    "Zu dunkel,\nbitte heller",
  );
  // Der Wechsel ohne Begründung eines Agenten.
  expect(within(second as HTMLElement).getByText("ComfyUI Bot")).toBeTruthy();
  expect(within(second as HTMLElement).getByText("(Agent)")).toBeTruthy();
  expect(within(second as HTMLElement).getByText("In review")).toBeTruthy();
  expect(second?.querySelectorAll("p")).toHaveLength(2);

  // Version 2: zwei Wechsel, der letzte vom Admin-Token.
  const two = versionItem(versions, 2);
  const detailsTwo = two.getByText("Status history (2 changes)").closest("details") as HTMLElement;
  expect(within(detailsTwo).getByText("Admin token")).toBeTruthy();
  // Eine Anfrage für Panel und Zeitleiste zusammen.
  expect(calls(all, historyRoute)).toHaveLength(1);
});

test("Versionen ohne Statuswechsel zeigen keinen Verlauf", async () => {
  const { versions } = await open("/p/space-boys/a/hull", { statusChanges: [S3] });
  expect(versionItem(versions, 1).queryByText(/Status history/)).toBeNull();
  expect(versionItem(versions, 2).getByText("Status history (1 change)")).toBeTruthy();
});

test("Zeitleiste: Wechsel mit Begründung stehen zwischen den Threads nach Zeit, nur lesbar, ohne Wechsel ohne Begründung", async () => {
  const { comments } = await open("/p/space-boys/a/hull", {
    statusChanges: CHANGES,
    comments: [C1, C3, C6],
  });
  const list = await comments.findByRole("list", { name: "Open threads and status changes" });
  const texts = Array.from(list.children).map((li) => li.textContent ?? "");
  // C3 (10:00), dann S3 (10:15), dann C6 (10:30), dann S4 (12:00); S1/S2 gehören zu Version 1.
  expect(texts).toHaveLength(4);
  expect(texts[0]).toContain("Textur sieht gut aus.");
  expect(texts[1]).toContain("Sieht gut aus");
  expect(texts[2]).toContain("Kante links prüfen");
  expect(texts[3]).toContain("Doch noch einmal prüfen");

  const approved = within(list.children[1] as HTMLElement);
  expect(approved.getByText("Rainer")).toBeTruthy();
  expect(approved.getByText("Approved")).toBeTruthy();
  expect(approved.queryAllByRole("button")).toHaveLength(0);
  // Das Admin-Token als Urheber; der Eintrag kennt keinen Versionsbezug, solange eine Version angezeigt wird.
  const review = within(list.children[3] as HTMLElement);
  expect(review.getByText("Admin token")).toBeTruthy();
  expect(review.getByText("In review")).toBeTruthy();
  expect(review.queryByText("Version 2")).toBeNull();
  // Ein Eintrag der Zeitleiste ist kein Kommentar: Er hat weder Antworten noch Erledigen.
  expect(comments.getAllByRole("button", { name: "Resolve" })).toHaveLength(2);
  expect(comments.getAllByRole("button", { name: "Reply" })).toHaveLength(2);
});

test("Zeitleiste: Version 1 zeigt ihren Wechsel mit Begründung, „Alle Versionen“ alle mit Versionsbezug", async () => {
  const { comments } = await open("/p/space-boys/a/hull?v=1", {
    statusChanges: CHANGES,
    comments: [C1, C3, C6],
  });
  const list = await comments.findByRole("list", { name: "Open threads and status changes" });
  expect(Array.from(list.children).map((li) => li.textContent)).toEqual([
    expect.stringContaining("Erster Eindruck"),
    expect.stringContaining("Zu dunkel,"), // Wechsel S1 um 10:30; S2 hat keine Begründung
  ]);

  fireEvent.click(comments.getByRole("checkbox", { name: "All versions" }));
  await comments.findByText("Textur sieht gut aus.");
  const all = within(comments.getByRole("list", { name: "Open threads and status changes" }));
  const order = Array.from(all.getAllByRole("listitem", { hidden: false }))
    .filter(
      (li) => li.parentElement?.getAttribute("aria-label") === "Open threads and status changes",
    )
    .map((li) => li.textContent ?? "");
  expect(
    order.map((t) =>
      ["Erster", "Zu dunkel", "Textur", "Sieht gut", "Kante", "Doch noch"].findIndex((s) =>
        t.includes(s),
      ),
    ),
  ).toEqual([0, 1, 2, 3, 4, 5]);
  // Mit Versionsbezug: Die Version 2 ist ein Link dorthin, die angezeigte Version 1 nur Text.
  const entry = within(all.getByText(/Sieht gut aus/).closest("li") as HTMLElement);
  expect(entry.getByRole("link", { name: "Version 2" }).getAttribute("href")).toBe(
    "/p/space-boys/a/hull?v=2",
  );
  const own = within(all.getByText(/Zu dunkel,/).closest("li") as HTMLElement);
  expect(own.getByText("Version 1").closest("a")).toBeNull();
});

test("Kürzel a gibt frei, r öffnet den Dialog; bei einem Status, den die Taste schon setzte, tut sie nichts", async () => {
  const { page, calls: all } = await open();
  expect(press(document.body, { key: "a" })).toBe(false);
  await waitFor(() => expect(group(page).queryByRole("button", { name: "Approve" })).toBeNull());
  expect(calls(all, statusRoute(2))[0]?.body).toEqual({ status: "approved" });

  // Freigegeben: a ist nicht mehr belegt, die Taste wird nicht verbraucht.
  expect(press(document.body, { key: "a" })).toBe(true);
  expect(calls(all, statusRoute(2))).toHaveLength(1);

  // r öffnet den Dialog; darin ist r ein Buchstabe.
  expect(press(document.body, { key: "r" })).toBe(false);
  const dialog = within(await screen.findByRole("dialog", { name: "Reject version 2" }));
  const reason = dialog.getByLabelText("Reason (optional)") as HTMLTextAreaElement;
  press(reason, { key: "a" });
  press(reason, { key: "r" });
  expect(calls(all, statusRoute(2))).toHaveLength(1);
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  fireEvent.change(reason, { target: { value: "r" } });
  fireEvent.click(dialog.getByRole("button", { name: "Reject" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(calls(all, statusRoute(2))[1]?.body).toEqual({ status: "rejected", reason: "r" });

  // Verworfen: r ist nicht mehr belegt.
  expect(press(document.body, { key: "r" })).toBe(true);
});

test("a und r ruhen in Eingabefeldern und auf der Viewer-Bühne", async () => {
  const { page, calls: all } = await open();
  for (const key of ["a", "r"]) {
    press(page.getByLabelText("Add tag"), { key });
    press(await page.findByRole("application", { name: "Image view: Hull" }), { key });
  }
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(calls(all, statusRoute(2))).toHaveLength(0);
  // Auch Strg+A (Alles markieren) gehört dem Browser.
  expect(press(document.body, { key: "a", ctrlKey: true })).toBe(true);
  expect(calls(all, statusRoute(2))).toHaveLength(0);
});

test("Kürzel j und k zeigen die vorige und die nächste Version, am Rand tun sie nichts", async () => {
  const { router, page } = await open();
  expect(press(document.body, { key: "k" })).toBe(false); // schon die neueste: nichts zu zeigen
  expect(router.state.location.search).toEqual({});

  press(document.body, { key: "j" });
  await waitFor(() => expect(router.state.location.search).toEqual({ v: 1 }));
  await page.findByText("Showing version 1");
  expect(page.getByRole("group", { name: "Status of version 1" })).toBeTruthy();
  press(document.body, { key: "j" }); // Version 1 ist die erste
  press(document.body, { key: "k" });
  await waitFor(() => expect(router.state.location.search).toEqual({ v: 2 }));
  await page.findByText("Showing version 2 (current)");
});

test("j und k ruhen in Eingabefeldern und auf der Viewer-Bühne", async () => {
  const { router, page } = await open();
  for (const key of ["j", "k"]) {
    press(page.getByLabelText("Add tag"), { key });
    press(await page.findByRole("application", { name: "Image view: Hull" }), { key });
  }
  expect(router.state.location.search).toEqual({});
});

test("? listet die Kürzel für Freigeben, Verwerfen und die Versionen", async () => {
  const { page } = await open();
  press(document.body, { key: "?", shiftKey: true });
  const help = within(await screen.findByRole("dialog", { name: "Keyboard shortcuts" }));
  expect(help.getByText("Approve the shown version")).toBeTruthy();
  expect(help.getByText("Reject the shown version (asks for a reason)")).toBeTruthy();
  expect(help.getByText("Show the previous version")).toBeTruthy();
  expect(help.getByText("Show the next version")).toBeTruthy();
  expect(help.getByText("Write a comment")).toBeTruthy();
  const keys = help.getAllByText(/^(a|r|j|k|c|\?)$/).map((k) => k.textContent);
  expect(keys.sort()).toEqual(["?", "a", "c", "j", "k", "r"]);
  fireEvent.click(help.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(page.getByRole("group", { name: "Status of version 2" })).toBeTruthy();
});

test("Deutsch: Aktionen, Dialog und Verlauf sind übersetzt", async () => {
  await i18n.changeLanguage("de");
  try {
    server({ statusChanges: [S3] });
    renderApp("/p/space-boys/a/hull");
    const page = await main();
    await page.findByRole("heading", { name: "Hull", level: 1 });
    const versions = within(await page.findByRole("region", { name: "Versionen" }));
    const actions = within(await page.findByRole("group", { name: "Status von Version 2" }));
    expect(buttonNames(actions)).toEqual(["Zur Prüfung", "Freigeben", "Verwerfen"]);
    expect(await versions.findByText("Statusverlauf (1 Änderung)")).toBeTruthy();
    fireEvent.click(actions.getByRole("button", { name: "Verwerfen" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Version 2 verwerfen" }));
    expect(dialog.getByLabelText("Begründung (optional)")).toBeTruthy();
    expect(dialog.getByText("Höchstens 2000 Zeichen.")).toBeTruthy();
    expect(dialog.getByRole("button", { name: "Abbrechen" })).toBeTruthy();
    // Der Status heißt in der Oberfläche durchgehend „verworfen“.
    expect(i18n.t("assets.status.rejected")).toBe("Verworfen");
  } finally {
    await i18n.changeLanguage("en");
  }
});

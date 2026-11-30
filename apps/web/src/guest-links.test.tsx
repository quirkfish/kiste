// Gast-Links auf der Asset-Seite (#216, F-76, ADR 0019): Knopf und Panel je Rolle, der Dialog mit einmaliger Anzeige des
// Links, Warnungen und ehrlichen Texten, die Liste mit Zuständen und das Widerrufen. Die Erwartung je Rolle steht von Hand
// hier, nicht aus `can` berechnet.
import { KisteApiError, type ShareLink } from "@kiste/api";
import { onlineManager } from "@tanstack/react-query";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, expect, test, vi } from "vitest";
import { errorText } from "@/lib/errors";
import { roleLoaded } from "./test-roles";
import {
  type Call,
  chooseAssetAction,
  type FakeState,
  fakeServer,
  guestTokenOf,
  hit,
  LINK_CREATOR,
  ME,
  project,
  renderApp,
  shareLink,
  type,
  version,
} from "./test-utils";

// Ship ist ein Modell. Der echte Viewer lädt three.js nach; das Laden endet oft erst im nächsten Test und blockiert
// ihn sekundenlang (unter Last über das Timeout). Hier geht es um Gast-Links, nicht um den Viewer.
vi.mock("@/components/asset-detail/viewers/model-viewer", () => ({
  default: () => <p>model viewer</p>,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "clipboard");
});

const HULL = hit("space-boys", "Hull", { currentVersion: 2 });
const SHIP = hit("space-boys", "Ship", { type: "model", currentVersion: 2 });
const SPACE = project("space-boys", { name: "Space Boys" });
const SELF = { id: ME.id, handle: ME.handle, name: ME.name, kind: "human" } as const;
const TOKEN = guestTokenOf(1);
const LINK = `https://kiste.example/s/${TOKEN}`;

const dialog = () => within(screen.getByRole("dialog"));
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
const count = (calls: Call[], route: string) => calls.filter((c) => c.route === route).length;
const options = (select: HTMLElement) =>
  [...(select as HTMLSelectElement).options].map((option) => option.textContent);
/**
 * Gibt es im Menü „…“ der Seite den Eintrag „Guest link“ (ADR 0029)? Ohne Menü (die Rolle erlaubt keine Aktion) nicht.
 * Das Menü geht danach wieder zu.
 */
async function guestButton() {
  const more = screen.queryByRole("button", { name: "More actions" });
  if (!more) return false;
  fireEvent.keyDown(more, { key: "Enter" });
  const menu = await screen.findByRole("menu");
  const found = within(menu).queryByRole("menuitem", { name: "Guest link" }) !== null;
  fireEvent.keyDown(menu, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  return found;
}
const guestPanel = () => screen.queryByRole("region", { name: "Guest links" });
/** Ein Klick neben den Dialog; Radix hört darauf erst nach dem ersten Takt. */
async function clickOutside() {
  await new Promise((resolve) => setTimeout(resolve, 10));
  fireEvent.pointerDown(document.body);
  fireEvent.pointerUp(document.body);
  fireEvent.click(document.body);
  await new Promise((resolve) => setTimeout(resolve, 20));
}

/** Die Caches des Query-Clients als Text: Schlüssel und Daten der Queries, Schlüssel und Zustand der Mutationen. */
function cacheDump(queryClient: ReturnType<typeof renderApp>["options"]["context"]["queryClient"]) {
  return JSON.stringify([
    queryClient
      .getQueryCache()
      .getAll()
      .map((query) => [query.queryKey, query.state]),
    queryClient
      .getMutationCache()
      .getAll()
      .map((mutation) => [mutation.options.mutationKey, mutation.state]),
  ]);
}

/** Öffnet die Asset-Seite von Hull (Versionen 1 und 2, `hull.png`); ohne `me` als globaler Admin. */
async function open(state: Partial<FakeState> = {}, path = "/p/space-boys/a/hull") {
  const fake: FakeState = {
    loggedIn: true,
    projects: [SPACE],
    assets: [HULL, SHIP],
    versions: {
      [HULL.id]: [version(HULL.id, 1), version(HULL.id, 2)],
      [SHIP.id]: [
        version(SHIP.id, 1, {
          files: [
            {
              path: "ship.glb",
              sha256: "a".repeat(64),
              role: "main",
              size: 9,
              mime: "model/gltf-binary",
            },
          ],
        }),
        version(SHIP.id, 2, {
          files: [
            {
              path: "ship.gltf",
              sha256: "b".repeat(64),
              role: "main",
              size: 9,
              mime: "model/gltf+json",
            },
            {
              path: "ship.bin",
              sha256: "c".repeat(64),
              role: "extra",
              size: 9,
              mime: "application/octet-stream",
            },
          ],
        }),
      ],
    },
    ...state,
  };
  const calls = fakeServer(fake);
  const router = renderApp(path);
  const page = within(await screen.findByRole("main"));
  await page.findByRole("region", { name: "Versions" });
  await roleLoaded("Space Boys");
  return { calls, router, state: fake, page };
}

async function openDialog() {
  await chooseAssetAction("Guest link");
  await screen.findByRole("dialog", { name: "Create guest link" });
  // Die Versionen kommen aus dem Cache der Seite; das Formular steht danach.
  return dialog().findByRole("combobox", { name: "Version" });
}

async function createLink() {
  await openDialog();
  fireEvent.click(dialog().getByRole("button", { name: "Create link" }));
  return screen.findByRole("dialog", { name: "Guest link created" });
}

const withRole = (role: "viewer" | "commenter" | "editor" | "project_admin") => ({
  me: { isAdmin: false },
  projects: [project("space-boys", { name: "Space Boys", role })],
});

test.each([
  ["viewer", false],
  ["commenter", false],
  ["editor", true],
  ["project_admin", true],
] as const)("Rolle %s: Knopf und Panel sichtbar = %s", async (role, visible) => {
  const { calls } = await open(withRole(role));
  if (visible) {
    expect(await guestButton()).toBe(true);
    expect(await screen.findByRole("region", { name: "Guest links" })).toBeTruthy();
  } else {
    // Die Rolle ist bekannt (Seitenleiste geladen): Was jetzt fehlt, fehlt wegen der Rolle.
    expect(await guestButton()).toBe(false);
    expect(guestPanel()).toBeNull();
    expect(count(calls, `GET /assets/${HULL.id}/share-links`)).toBe(0);
  }
});

test("globaler Admin (im Projekt nur Betrachter): Knopf und Panel", async () => {
  await open({ projects: [project("space-boys", { name: "Space Boys", role: "viewer" })] });
  expect(await guestButton()).toBe(true);
  expect(await screen.findByRole("region", { name: "Guest links" })).toBeTruthy();
});

test("archiviertes Asset: kein Knopf, das Panel bleibt (ansehen und widerrufen)", async () => {
  await open({
    assets: [{ ...HULL, archivedAt: "2026-01-02T00:00:00.000Z" }],
    guestLinks: { [HULL.id]: [shareLink("sl1", { label: "Kunde" })] },
  });
  const panel = within(await screen.findByRole("region", { name: "Guest links" }));
  expect(await panel.findByText("Kunde")).toBeTruthy();
  expect(panel.getByRole("button", { name: /Revoke guest link/ })).toBeTruthy();
  expect(await guestButton()).toBe(false);
});

test("ohne angezeigte Version (unbekannte Nummer): kein Knopf, das Panel bleibt", async () => {
  await open({}, "/p/space-boys/a/hull?v=9");
  await screen.findByText("Version 9 does not exist");
  expect(await screen.findByRole("region", { name: "Guest links" })).toBeTruthy();
  expect(await guestButton()).toBe(false);
});

test("Kandidaten-Set: weder Knopf noch Panel", async () => {
  const set = hit("space-boys", "Anchor Run", { id: "set1", kind: "candidate_set" });
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets: [set], versions: {} });
  renderApp("/p/space-boys/sets/anchor-run");
  await screen.findByRole("heading", { name: "Anchor Run", level: 1 });
  await roleLoaded("Space Boys");
  expect(await guestButton()).toBe(false);
  expect(guestPanel()).toBeNull();
  expect(calls.some((c) => c.route.endsWith("/share-links"))).toBe(false);
});

test("Formular: Version vorbelegt mit der angezeigten und wählbar, Ablauf 7 Tage aus genau 1/7/30/90, Etikett leer; der Body hat alle vier Felder", async () => {
  const { calls } = await open({}, "/p/space-boys/a/hull?v=1");
  const versionSelect = await openDialog();
  expect((versionSelect as HTMLSelectElement).value).toBe("1");
  expect(options(versionSelect)).toEqual(["Version 2", "Version 1"]);
  expect(dialog().getByText("Frozen: the guest doesn't see later versions.")).toBeTruthy();
  const expires = dialog().getByRole("combobox", { name: "Valid for" });
  expect((expires as HTMLSelectElement).value).toBe("7");
  expect(options(expires)).toEqual(["1 day", "7 days", "30 days", "90 days"]);
  const label = dialog().getByRole("textbox", { name: "Label" }) as HTMLInputElement;
  expect(label.value).toBe("");
  expect(label.maxLength).toBe(100);
  expect(dialog().getByText(/guests never see it/)).toBeTruthy();

  fireEvent.change(versionSelect, { target: { value: "2" } });
  fireEvent.change(expires, { target: { value: "30" } });
  type("Label", "  Für Kunde X ");
  fireEvent.click(dialog().getByRole("button", { name: "Create link" }));
  await screen.findByRole("dialog", { name: "Guest link created" });
  expect(calls.find((c) => c.route === "POST /share-links")?.body).toEqual({
    assetId: HULL.id,
    version: 2,
    expiresInDays: 30,
    label: "Für Kunde X",
  });
});

test("Vorgaben unverändert: Body mit der angezeigten Version, 7 Tagen und leerem Etikett", async () => {
  const { calls } = await open();
  await createLink();
  expect(calls.find((c) => c.route === "POST /share-links")?.body).toEqual({
    assetId: HULL.id,
    version: 2,
    expiresInDays: 7,
    label: "",
  });
});

test("einmalig: Link mit Kopieren, in keinem Cache; Klick daneben schließt nicht; nach „Done“ ist er nirgends mehr und ein neuer Dialog zeigt das Formular", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  const { router, state } = await open();
  const { queryClient } = router.options.context;

  await createLink();
  expect(dialog().getByText(LINK).tagName).toBe("CODE");
  expect(dialog().getByText(/Only visible now/)).toBeTruthy();
  expect(
    dialog().getByText("Lost the link? Revoke it in the list and create a new one."),
  ).toBeTruthy();
  expect(cacheDump(queryClient)).not.toContain(TOKEN);
  expect(
    document.activeElement?.contains(dialog().getByRole("heading", { name: "Guest link created" })),
  ).toBe(true);

  fireEvent.click(dialog().getByRole("button", { name: "Copy guest link" }));
  await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(LINK));
  expect((await dialog().findByRole("status")).textContent).toBe("Copied");

  await clickOutside();
  expect(screen.getByRole("dialog", { name: "Guest link created" })).toBeTruthy();

  fireEvent.click(dialog().getByRole("button", { name: "Done" }));
  await closed();
  expect(document.body.textContent).not.toContain(TOKEN);
  expect(cacheDump(queryClient)).not.toContain(TOKEN);
  expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain(TOKEN);
  // Die Liste lädt neu und zeigt den Link, ohne Token.
  const panel = within(screen.getByRole("region", { name: "Guest links" }));
  expect(await panel.findByText("No label")).toBeTruthy();
  expect(state.guestLinks?.[HULL.id]).toHaveLength(1);
  expect(document.body.textContent).not.toContain(TOKEN);

  await openDialog();
  expect(dialog().getByRole("button", { name: "Create link" })).toBeTruthy();
  expect(document.body.textContent).not.toContain(TOKEN);
});

test("Anfrage läuft: Knopf gesperrt, Esc, Klick daneben und Abbrechen schließen nicht; danach erscheint der Link (eine Anfrage)", async () => {
  let respond = () => {};
  const blocked = new Promise<void>((resolve) => {
    respond = resolve;
  });
  const { calls } = await open({ blocked: { "POST /share-links": blocked } });
  await openDialog();
  await new Promise((resolve) => setTimeout(resolve, 10));
  fireEvent.click(dialog().getByRole("button", { name: "Create link" }));

  const submit = (await dialog().findByRole("button", { name: "Creating …" })) as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
  fireEvent.click(submit);
  fireEvent.submit(submit.closest("form") as HTMLFormElement);
  expect((dialog().getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await clickOutside();
  expect(screen.getByRole("dialog", { name: "Create guest link" })).toBeTruthy();

  respond();
  await screen.findByRole("dialog", { name: "Guest link created" });
  expect(count(calls, "POST /share-links")).toBe(1);
  // Ist der Link zu sehen, schließt Esc (wie bei Tokens), der Klick daneben nicht (oben geprüft).
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await closed();
  expect(document.body.textContent).not.toContain(TOKEN);
});

test("Warnungen vor dem Anlegen nach der Adresse der Seite (hier http://localhost), danach nach dem gelieferten Link", async () => {
  expect(window.location.origin).toBe("http://localhost:3000");
  await open({ publicUrl: "https://kiste.example" });
  await openDialog();
  const before = dialog()
    .getAllByRole("note")
    .map((note) => note.textContent);
  expect(before).toEqual([
    expect.stringMatching(/runs on localhost/),
    expect.stringMatching(/uses http/),
  ]);
  fireEvent.click(dialog().getByRole("button", { name: "Create link" }));
  await screen.findByRole("dialog", { name: "Guest link created" });
  expect(dialog().queryAllByRole("note")).toHaveLength(0);
});

test.each([
  ["https://kiste.example.org", []],
  ["http://kiste.example.org", [/token travels unencrypted/]],
  ["http://localhost:3000", [/points to localhost/, /token travels unencrypted/]],
  ["http://127.0.0.1:3000", [/points to localhost/, /token travels unencrypted/]],
  ["https://[::1]", [/points to localhost/]],
])("Warnungen nach dem Anlegen bei %s", async (publicUrl, expected) => {
  await open({ publicUrl });
  await createLink();
  const notes = dialog().queryAllByRole("note");
  expect(notes).toHaveLength(expected.length);
  expected.forEach((text, i) => {
    expect(notes[i]?.textContent).toMatch(text);
  });
});

test("ehrlicher Hinweis: Dateiname und Download der Hauptdatei; bei .gltf auch alle Dateien der Version; kein Kopierschutz versprochen", async () => {
  await open({}, "/p/space-boys/a/ship?v=1");
  const versionSelect = await openDialog();
  const exposure = () => dialog().getByText(/^View only is not copy protection/).textContent ?? "";
  expect(exposure()).toMatch(/see the file name and can download the main file\.$/);
  expect(exposure()).not.toMatch(/files of this version/);

  fireEvent.change(versionSelect, { target: { value: "2" } });
  expect(exposure()).toMatch(/download the main file and the files of this version that it loads/);
  expect(exposure()).toMatch(/even one the glTF doesn't reference/);

  // Nichts im Dialog verspricht, dass sich etwas nicht kopieren oder herunterladen ließe.
  const text = screen.getByRole("dialog").textContent ?? "";
  expect(text).not.toMatch(
    /can(no|')t (be )?(copied|downloaded)|protected|prevents? (copying|download)/i,
  );
});

const LIST: ShareLink[] = [
  shareLink("sl5", { label: "Kunde X", version: 2, lastAccessedAt: "2025-12-31T23:00:00.000Z" }),
  shareLink("sl4", { label: "", version: 1 }),
  shareLink("sl3", {
    label: "Altes Review",
    state: "revoked",
    revokedAt: "2026-01-02T00:00:00.000Z",
    revokedBy: { id: "u-ben", handle: "ben", name: "Ben Rot", kind: "human" },
  }),
  shareLink("sl2", {
    label: "Beim Deaktivieren",
    state: "revoked",
    revokedAt: "2026-01-02T00:00:00.000Z",
    revokedBy: null,
  }),
  shareLink("sl1", { label: "Abgelaufen", state: "expired" }),
  shareLink("sl0", { label: "Ruht", state: "suspended", createdBy: SELF }),
];

test("Liste: Etikett, Version, Zustand, Ersteller, Anlage, Ablauf, zuletzt geöffnet; Reihenfolge der Antwort; Widerruf mit oder ohne Person; Grund beim Ruhen", async () => {
  await open({ guestLinks: { [HULL.id]: structuredClone(LIST) } });
  const list = within(await screen.findByRole("list", { name: "Guest links" }));
  const item = (title: string) =>
    within(list.getByRole("heading", { name: title, level: 3 }).closest("li") as HTMLElement);

  expect(list.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
    "Kunde X",
    "No label",
    "Altes Review",
    "Beim Deaktivieren",
    "Abgelaufen",
    "Ruht",
  ]);
  const kunde = item("Kunde X");
  expect(kunde.getByText("Version 2")).toBeTruthy();
  expect(kunde.getByText("Active")).toBeTruthy();
  expect(kunde.getByText("Created by")).toBeTruthy();
  expect(kunde.getByText(LINK_CREATOR.name)).toBeTruthy();
  expect(kunde.getByText("Created")).toBeTruthy();
  expect(kunde.getByText("Valid until")).toBeTruthy();
  expect(kunde.getByText("Last opened")).toBeTruthy();
  expect(kunde.queryByText("never opened")).toBeNull();
  expect(item("No label").getByText("Version 1")).toBeTruthy();
  expect(item("No label").getByText("never opened")).toBeTruthy();
  expect(item("Altes Review").getByText("Revoked")).toBeTruthy();
  expect(item("Altes Review").getByText(/^revoked by Ben Rot/)).toBeTruthy();
  expect(item("Beim Deaktivieren").getByText(/^revoked\b/)).toBeTruthy();
  expect(item("Beim Deaktivieren").queryByText(/revoked by/)).toBeNull();
  expect(item("Abgelaufen").getByText("Expired")).toBeTruthy();
  expect(item("Abgelaufen").getByText("Expired on")).toBeTruthy();
  expect(item("Ruht").getByText("Suspended")).toBeTruthy();
  expect(
    item("Ruht").getByText(/delivers nothing right now: its creator lost the editor role/),
  ).toBeTruthy();
  for (const title of ["Altes Review", "Beim Deaktivieren", "Abgelaufen"]) {
    expect(item(title).queryByRole("button", { name: /Revoke/ })).toBeNull();
  }
  // Admin: aktive und ruhende lassen sich widerrufen, die Knöpfe heißen verschieden.
  const names = list
    .getAllByRole("button", { name: /Revoke guest link/ })
    .map((button) => button.getAttribute("aria-label"));
  expect(names).toHaveLength(3);
  expect(new Set(names).size).toBe(3);
  expect(names[0]).toBe("Revoke guest link “Kunde X” (version 2)");
  expect(names[1]).toMatch(/^Revoke guest link for version 1 from /);
});

test("leere Liste: „No guest link yet“", async () => {
  await open();
  const panel = within(await screen.findByRole("region", { name: "Guest links" }));
  expect(await panel.findByText("No guest link yet")).toBeTruthy();
});

test("Liste scheitert: Fehleranzeige mit Erneut versuchen", async () => {
  await open({ failing: [`GET /assets/${HULL.id}/share-links`] });
  const panel = within(await screen.findByRole("region", { name: "Guest links" }));
  expect(await panel.findByRole("alert", {}, { timeout: 5000 })).toBeTruthy();
  expect(panel.getByRole("button", { name: "Try again" })).toBeTruthy();
});

test("Bearbeiter: widerruft nur eigene Links; Projekt-Admin auch fremde", async () => {
  const links = [
    shareLink("sl2", { label: "Eigener", createdBy: SELF }),
    shareLink("sl1", { label: "Von Anna" }),
  ];
  await open({ ...withRole("editor"), guestLinks: { [HULL.id]: structuredClone(links) } });
  const list = within(await screen.findByRole("list", { name: "Guest links" }));
  expect(
    list.getByRole("button", { name: "Revoke guest link “Eigener” (version 1)" }),
  ).toBeTruthy();
  expect(
    list.queryByRole("button", { name: "Revoke guest link “Von Anna” (version 1)" }),
  ).toBeNull();
  cleanup();

  await open({ ...withRole("project_admin"), guestLinks: { [HULL.id]: structuredClone(links) } });
  const admin = within(await screen.findByRole("list", { name: "Guest links" }));
  expect(
    admin.getByRole("button", { name: "Revoke guest link “Von Anna” (version 1)" }),
  ).toBeTruthy();
});

test("Widerrufen: Rückfrage, Abbrechen ändert nichts; danach widerrufen von mir, Fokus auf der Karte", async () => {
  const { calls, state } = await open({
    guestLinks: { [HULL.id]: [shareLink("sl1", { label: "Kunde X" })] },
  });
  const button = await screen.findByRole("button", {
    name: "Revoke guest link “Kunde X” (version 1)",
  });
  fireEvent.click(button);
  await screen.findByRole("dialog", { name: "Revoke guest link “Kunde X”?" });
  expect(
    dialog().getByText(
      "The link stops working immediately. What a guest has already loaded can't be taken back.",
    ),
  ).toBeTruthy();
  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  await closed();
  expect(count(calls, "POST /share-links/sl1/revoke")).toBe(0);

  fireEvent.click(screen.getByRole("button", { name: "Revoke guest link “Kunde X” (version 1)" }));
  await screen.findByRole("dialog", { name: "Revoke guest link “Kunde X”?" });
  fireEvent.click(dialog().getByRole("button", { name: "Revoke guest link" }));
  await closed();
  expect(count(calls, "POST /share-links/sl1/revoke")).toBe(1);
  expect(state.guestLinks?.[HULL.id]?.[0]?.state).toBe("revoked");
  const card = screen
    .getByRole("heading", { name: "Kunde X", level: 3 })
    .closest("li") as HTMLElement;
  await waitFor(() => expect(within(card).getByText("Revoked")).toBeTruthy());
  expect(within(card).getByText(/^revoked by Rainer/)).toBeTruthy();
  expect(within(card).queryByRole("button", { name: /Revoke/ })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(card));
});

test("Widerrufen scheitert mit 403: Der Text bleibt im Dialog, nicht der CSRF-Text", async () => {
  await open({
    guestLinks: { [HULL.id]: [shareLink("sl1", { label: "Kunde X" })] },
    denied: { "POST /share-links/sl1/revoke": "insufficient_role" },
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "Revoke guest link “Kunde X” (version 1)" }),
  );
  await screen.findByRole("dialog", { name: "Revoke guest link “Kunde X”?" });
  fireEvent.click(dialog().getByRole("button", { name: "Revoke guest link" }));
  expect((await dialog().findByRole("alert")).textContent).toMatch(
    /^Your role in this project doesn't allow this: guest links need at least the editor role/,
  );
  expect(screen.getByRole("dialog", { name: "Revoke guest link “Kunde X”?" })).toBeTruthy();
});

test("Widerrufen eines Links, den es nicht mehr gibt: 404 mit eigenem Text", async () => {
  const { state } = await open({
    guestLinks: { [HULL.id]: [shareLink("sl1", { label: "Kunde X" })] },
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "Revoke guest link “Kunde X” (version 1)" }),
  );
  await screen.findByRole("dialog", { name: "Revoke guest link “Kunde X”?" });
  // Inzwischen ist der Link weg (etwa mit dem Asset verschoben in ein Projekt ohne Rolle).
  state.guestLinks = {};
  fireEvent.click(dialog().getByRole("button", { name: "Revoke guest link" }));
  expect((await dialog().findByRole("alert")).textContent).toBe(
    "The asset, the version or the guest link no longer exists.",
  );
});

test.each([
  ["403", { denied: { "POST /share-links": "insufficient_role" } }, /^Your role in this project/],
  [
    "409",
    { conflicts: { "POST /share-links": "conflict" } },
    /^The asset or its project is archived\.$/,
  ],
])("Anlegen scheitert mit %s: verständlicher Text im Formular", async (_, state, expected) => {
  await open(state);
  await openDialog();
  fireEvent.click(dialog().getByRole("button", { name: "Create link" }));
  expect((await dialog().findByRole("alert")).textContent).toMatch(expected);
  expect(screen.getByRole("dialog", { name: "Create guest link" })).toBeTruthy();
  expect(document.body.textContent).not.toContain("/s/");
});

test("Fehlertexte: je Code ein eigener Text in de und en, nie der CSRF-Text und nie „Unbekannter Fehler“", async () => {
  const apiError = (status: number, code: string) =>
    new KisteApiError(status, { error: { code, message: code } });
  const errors = [
    apiError(403, "insufficient_role"),
    apiError(409, "conflict"),
    apiError(422, "invalid"),
    apiError(404, "not_found"),
    apiError(403, "forbidden"),
    new TypeError("Failed to fetch"),
  ];
  for (const lng of ["de", "en"]) {
    const t = i18n.getFixedT(lng);
    const texts = errors.map((error) => errorText(t, error, "guestLinks"));
    expect(new Set(texts).size, lng).toBe(errors.length);
    for (const text of texts) {
      expect(text).not.toBe(t("errors.forbidden"));
      expect(text).not.toBe(t("errors.unknown"));
      expect(text).not.toBe(t("errors.not_found"));
      expect(text).not.toBe(t("errors.invalid"));
    }
    expect(texts[5]).toBe(t("errors.network"));
  }
});

test("offline: Anlegen scheitert sofort mit der Netzmeldung, statt zu pausieren; später geht nichts mehr raus", async () => {
  const { calls } = await open({ offline: ["POST /share-links"] });
  await openDialog();
  try {
    onlineManager.setOnline(false);
    fireEvent.click(dialog().getByRole("button", { name: "Create link" }));
    expect((await dialog().findByRole("alert")).textContent).toBe(
      "No connection to the server. Check your connection and try again.",
    );
    expect(
      (dialog().getByRole("button", { name: "Create link" }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(count(calls, "POST /share-links")).toBe(1);
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    await closed();
    onlineManager.setOnline(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(count(calls, "POST /share-links")).toBe(1);
  } finally {
    onlineManager.setOnline(true);
  }
});

test("offline: Widerrufen scheitert sofort mit der Netzmeldung; nach Abbrechen wird nichts nachgeholt", async () => {
  const { calls } = await open({
    guestLinks: { [HULL.id]: [shareLink("sl1", { label: "Kunde X" })] },
    offline: ["POST /share-links/sl1/revoke"],
  });
  const button = await screen.findByRole("button", {
    name: "Revoke guest link “Kunde X” (version 1)",
  });
  try {
    onlineManager.setOnline(false);
    fireEvent.click(button);
    await screen.findByRole("dialog", { name: "Revoke guest link “Kunde X”?" });
    fireEvent.click(dialog().getByRole("button", { name: "Revoke guest link" }));
    expect((await dialog().findByRole("alert")).textContent).toBe(
      "No connection to the server. Check your connection and try again.",
    );
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    await closed();
    onlineManager.setOnline(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(count(calls, "POST /share-links/sl1/revoke")).toBe(1);
  } finally {
    onlineManager.setOnline(true);
  }
});

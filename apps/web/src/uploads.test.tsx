import type { RenditionList } from "@kiste/api";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { type Call, castNames, fakeServer, hit, project, renderApp, version } from "./test-utils";

const MOON = project("moon-base", { name: "Moon Base" });
const HULL = hit("moon-base", "Hull", { currentVersion: 2 });

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
});

const file = (name: string, content = "bytes", type = "image/png") =>
  new File([content], name, { type, lastModified: 1 });
/** Was der Browser bei einem Drop liefert (jsdom hat kein DataTransfer): Dateien als Einträge, Ordner erkennbar. */
const transfer = (...entries: (File | "folder")[]) => ({
  types: ["Files"],
  items: entries.map((entry) => ({
    kind: "file",
    getAsFile: () => (entry === "folder" ? new File([], "Ordner") : entry),
    webkitGetAsEntry: () => (entry === "folder" ? { isDirectory: true } : null),
  })),
});
const drop = (...entries: (File | "folder")[]) => {
  fireEvent.dragEnter(document.body, { dataTransfer: transfer(...entries) });
  fireEvent.drop(document.body, { dataTransfer: transfer(...entries) });
};
const bar = () => screen.getByRole("region", { name: "Uploads" });
const main = async () => within(await screen.findByRole("main"));
const routes = (calls: Call[]) => calls.map((c) => c.route);
const gate = () => {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};

async function projectPage(state: Parameters<typeof fakeServer>[0] = { loggedIn: true }) {
  const calls = fakeServer({ projects: [MOON], assets: [], ...state });
  renderApp("/p/moon-base");
  const page = await main();
  await page.findByRole("heading", { name: "Moon Base", level: 1 });
  await page.findByText("No assets in this project yet");
  return { calls, page };
}

test("Dateien auf die Projektseite ziehen: je Datei ein Asset, Name ohne Endung, Raster aktualisiert sich", async () => {
  // Die Hintergrund-Jobs laufen noch: Das Raster muss sich schon vorher durch den Upload selbst auffrischen.
  const pending: RenditionList = { status: "pending", items: [] };
  const { calls, page } = await projectPage({
    loggedIn: true,
    renditions: { "a-moon-base-hull-final/1": pending, "a-moon-base-anker/1": pending },
  });

  // Beim Ziehen zeigt die Seite, wohin die Dateien gehen.
  fireEvent.dragEnter(document.body, { dataTransfer: transfer(file("a.png")) });
  expect(screen.getByText("Drop files to add them to “Moon Base”")).toBeTruthy();
  drop(file("Hull.final.png"), file("Anker.glb", "x", "model/gltf-binary"));
  expect(screen.queryByText("Drop files to add them to “Moon Base”")).toBeNull();

  await within(bar()).findByText("2 files uploaded");
  const created = calls.filter((c) => c.route === "POST /assets");
  expect(created.map((c) => c.body?.name)).toEqual(["Hull.final", "Anker"]);
  expect(created.map((c) => c.body?.project)).toEqual(["moon-base", "moon-base"]);
  // Die Liste lädt nach dem Upload neu: beide Assets stehen im Raster.
  await waitFor(() => expect(castNames()).toEqual(expect.arrayContaining(["Hull.final", "Anker"])));
  expect(page.queryByText("No assets in this project yet")).toBeNull();
  // Fertige Zeilen verweisen auf das Asset.
  const link = within(bar()).getByRole("link", { name: "Open Anker.glb" });
  expect(link.getAttribute("href")).toBe("/p/moon-base/a/anker");
});

test("dieselbe Datei zweimal abgelegt: ein Upload, ein Asset", async () => {
  const blocked = gate();
  const { calls } = await projectPage({ loggedIn: true, uploadsBlocked: blocked.promise });

  drop(file("a.png"));
  await within(bar()).findByRole("progressbar");
  drop(file("a.png"));
  expect(within(bar()).getAllByRole("listitem")).toHaveLength(1);

  blocked.release();
  await within(bar()).findByText("1 file uploaded");
  expect(routes(calls).filter((r) => r === "POST /assets")).toHaveLength(1);
});

test("Dateien über die Schaltfläche wählen", async () => {
  const { calls, page } = await projectPage();
  const picker = document.querySelector<HTMLInputElement>("input[type=file]");
  expect(picker?.multiple).toBe(true);
  expect(page.getByRole("button", { name: "Upload files" })).toBeTruthy();

  fireEvent.change(picker as HTMLInputElement, { target: { files: [file("Rumpf.png")] } });

  await within(bar()).findByText("1 file uploaded");
  expect(calls.find((c) => c.route === "POST /assets")?.body?.name).toBe("Rumpf");
});

test("zehn Bilder auf einmal: nie mehr als drei gleichzeitig, am Ende zehn Assets", async () => {
  const blocked = gate();
  const { calls } = await projectPage({ loggedIn: true, uploadsBlocked: blocked.promise });

  drop(...Array.from({ length: 10 }, (_, i) => file(`bild-${i}.png`, `inhalt ${i}`)));

  await waitFor(() => expect(routes(calls).filter((r) => r === "PUT /blobs")).toHaveLength(3));
  expect(within(bar()).getByText("Uploading 0 of 10 …")).toBeTruthy();
  expect(within(bar()).getAllByText("Waiting …")).toHaveLength(7);
  // Solange die ersten drei hängen, startet kein vierter.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(routes(calls).filter((r) => r === "PUT /blobs")).toHaveLength(3);

  blocked.release();
  await within(bar()).findByText("10 files uploaded");
  expect(routes(calls).filter((r) => r === "POST /assets")).toHaveLength(10);
  await waitFor(() => expect(castNames()).toHaveLength(10));
});

test("Fortschritt je Datei, Abbrechen nimmt sie aus der Leiste und stoppt die Anfrage", async () => {
  const blocked = gate();
  const { calls } = await projectPage({ loggedIn: true, uploadsBlocked: blocked.promise });

  drop(file("a.png", "aaaa"), file("b.png", "bbbb"));
  const progress = await within(bar()).findByRole("progressbar", {
    name: "Upload progress of a.png",
  });
  expect(progress.getAttribute("aria-valuenow")).toBe("0");
  expect(within(bar()).getByText("Uploading 0 of 2 …")).toBeTruthy();

  fireEvent.click(within(bar()).getByRole("button", { name: "Cancel upload of a.png" }));
  expect(within(bar()).queryByText("a.png")).toBeNull();
  expect(within(bar()).getByText("Uploading 0 of 1 …")).toBeTruthy();

  blocked.release();
  await within(bar()).findByText("1 file uploaded");
  // Nur b.png wurde angelegt; a.png ist abgebrochen und taucht nicht mehr auf.
  expect(calls.filter((c) => c.route === "POST /assets").map((c) => c.body?.name)).toEqual(["b"]);
  expect(within(bar()).queryByText("a.png")).toBeNull();
});

test("Fehler zeigt die Meldung und „Try again“ lädt die Datei erneut hoch", async () => {
  const failing = ["PUT /blobs"];
  const { calls } = await projectPage({ loggedIn: true, failing });

  drop(file("a.png"));
  const alert = await within(bar()).findByRole("alert");
  expect(alert.textContent).toBe("Internal server error");
  expect(within(bar()).getByText("1 upload failed")).toBeTruthy();

  failing.length = 0;
  fireEvent.click(within(bar()).getByRole("button", { name: "Try again: a.png" }));
  await within(bar()).findByText("1 file uploaded");
  expect(routes(calls).filter((r) => r === "PUT /blobs")).toHaveLength(2);
  expect(routes(calls).filter((r) => r === "POST /assets")).toHaveLength(1);
});

test("ein Verbindungsabbruch zeigt nach den Wiederholungen eine verständliche Meldung", async () => {
  await projectPage();
  const served = globalThis.fetch;
  let puts = 0;
  // Jeder PUT scheitert wie bei abgerissener Verbindung; gezählt, um die Wiederholungen zu prüfen.
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== "PUT") return served(input, init);
      puts++;
      return Promise.reject(new TypeError("fetch failed"));
    }),
  );
  vi.useFakeTimers({ shouldAdvanceTime: true });
  drop(file("a.png"));
  // Sechs Wiederholungen mit wachsender Wartezeit (1 s bis 30 s, zusammen 61 s), dann die Meldung.
  await vi.advanceTimersByTimeAsync(61_000);
  expect((await within(bar()).findByRole("alert")).textContent).toContain(
    "The connection was interrupted",
  );
  expect(puts).toBe(7);
}, 15_000); // sieben Anfragen samt Rendern zwischen den Wartezeiten; der CI-Runner auf dem NAS ist langsam

test("wieder online: an der Verbindung gescheiterte Uploads laufen von selbst weiter, andere nicht", async () => {
  const failing = ["POST /assets"];
  const { calls } = await projectPage({ loggedIn: true, failing });
  const served = globalThis.fetch;
  let offline = false;
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      offline && init?.method === "PUT"
        ? Promise.reject(new TypeError("fetch failed"))
        : served(input, init),
    ),
  );
  // a.png scheitert am Server (500, bleibt stehen), b.png an der Verbindung.
  drop(file("a.png"));
  await within(bar()).findByText("1 upload failed");
  offline = true;
  vi.useFakeTimers({ shouldAdvanceTime: true });
  drop(file("b.png", "andere bytes"));
  await vi.advanceTimersByTimeAsync(61_000);
  await within(bar()).findByText("2 uploads failed");
  vi.useRealTimers();

  offline = false;
  failing.length = 0;
  window.dispatchEvent(new Event("online"));
  await within(bar()).findByText("1 upload failed");
  expect(within(bar()).getByRole("button", { name: "Try again: a.png" })).toBeTruthy();
  expect(within(bar()).queryByRole("button", { name: "Try again: b.png" })).toBeNull();
  expect(calls.filter((c) => c.route === "POST /assets").map((c) => c.body?.name)).toEqual([
    "a",
    "b",
  ]);
}, 15_000); // zwei Uploads, einer davon mit allen Wiederholungen; der CI-Runner auf dem NAS ist langsam

test("große Datei: Fortschritt je Abschnitt, nach einem Fehler setzt „Try again“ an derselben Stelle fort", async () => {
  const { calls } = await projectPage();
  const served = globalThis.fetch;
  let patches = 0;
  // Der zweite Abschnitt scheitert einmal.
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === "PATCH" && ++patches === 2
        ? Promise.resolve(Response.json({ error: { code: "internal_error" } }, { status: 500 }))
        : served(input, init),
    ),
  );
  const MB = 1024 * 1024;

  drop(file("big.bin", "x".repeat(9 * MB), "application/octet-stream"));

  expect((await within(bar()).findByRole("alert")).textContent).toBe("Internal server error");
  // Der erste Abschnitt (4 MB von 9 MB) war schon angekommen.
  const progress = within(bar()).getByRole("progressbar", { name: "Upload progress of big.bin" });
  expect(progress.getAttribute("aria-valuenow")).toBe("44");
  fireEvent.click(within(bar()).getByRole("button", { name: "Try again: big.bin" }));
  await within(bar()).findByText("1 file uploaded");

  const sent = calls
    .filter((c) => c.route.startsWith("PATCH"))
    .map((c) => c.headers.get("upload-offset"));
  // Der gescheiterte Abschnitt ab 4 MB erreichte den Server nicht; nach „Try again“ geht es dort weiter,
  // nicht bei 0: ein einziger Upload, kein Byte doppelt.
  expect(sent).toEqual(["0", String(4 * MB), String(8 * MB)]);
  expect(routes(calls).filter((r) => r === "POST /uploads")).toHaveLength(1);
  expect(routes(calls)).toContain("HEAD /uploads/u1");
  expect(routes(calls).filter((r) => r === "POST /assets")).toHaveLength(1);
});

test("die Seite warnt beim Verlassen, solange Uploads laufen", async () => {
  const blocked = gate();
  await projectPage({ loggedIn: true, uploadsBlocked: blocked.promise });
  const leave = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(leave()).toBe(false);

  drop(file("a.png"));
  await within(bar()).findByRole("progressbar");
  expect(leave()).toBe(true);

  blocked.release();
  await within(bar()).findByText("1 file uploaded");
  expect(leave()).toBe(false);
});

test("Ordner werden übersprungen, die Dateien daneben hochgeladen", async () => {
  const { calls, page } = await projectPage();

  drop("folder", file("a.png"));

  expect((await page.findByRole("alert")).textContent).toContain("Folders can't be uploaded yet");
  await within(bar()).findByText("1 file uploaded");
  expect(routes(calls).filter((r) => r === "POST /assets")).toHaveLength(1);

  fireEvent.click(page.getByRole("button", { name: "Dismiss message" }));
  expect(page.queryByRole("alert")).toBeNull();
});

test("Dateien, die nicht aus dem Dateisystem kommen (Text, Links), löst das Ziehen nicht aus", async () => {
  const { calls } = await projectPage();
  const dataTransfer = { types: ["text/plain"], items: [] };
  fireEvent.dragEnter(document.body, { dataTransfer });
  fireEvent.drop(document.body, { dataTransfer });
  expect(screen.queryByRole("region", { name: "Uploads" })).toBeNull();
  expect(routes(calls)).not.toContain("PUT /blobs");
});

test("nach dem Upload wartet die Seite auf die Hintergrund-Jobs der neuen Version", async () => {
  const { calls } = await projectPage();
  drop(file("Hull.png"));
  await within(bar()).findByText("1 file uploaded");
  await waitFor(() =>
    expect(routes(calls)).toContain("GET /assets/a-moon-base-hull/versions/1/renditions"),
  );
});

// Detailseite: neue Version

const V1 = version(HULL.id, 1, { note: "erste", createdAt: "2026-01-01T10:00:00.000Z" });
const V2 = version(HULL.id, 2, { note: "zweite", createdAt: "2026-01-02T10:00:00.000Z" });

async function detailPage(state: Partial<Parameters<typeof fakeServer>[0]> = {}) {
  const calls = fakeServer({
    loggedIn: true,
    projects: [MOON],
    assets: [HULL],
    versions: { [HULL.id]: [V1, V2] },
    ...state,
  });
  renderApp("/p/moon-base/a/hull");
  const page = await main();
  await page.findByRole("heading", { name: "Hull", level: 1 });
  await page.findByRole("region", { name: "Versions" });
  return { calls, page };
}

test("Datei auf die Detailseite ziehen: nach der Notiz eine neue Version, die Seite zeigt sie an", async () => {
  // Die Jobs der neuen Version laufen noch: Die Seite muss sich schon durch den Upload selbst auffrischen.
  const { calls, page } = await detailPage({
    renditions: { [`${HULL.id}/3`]: { status: "pending", items: [] } },
  });
  expect(page.getByText("Showing version 2 (current)")).toBeTruthy();

  fireEvent.dragEnter(document.body, { dataTransfer: transfer(file("hull-v3.png")) });
  expect(screen.getByText("Drop a file to upload a new version of “Hull”")).toBeTruthy();
  drop(file("hull-v3.png", "dritte"));

  const dialog = await screen.findByRole("dialog", { name: "New version of Hull" });
  expect(within(dialog).getByText("hull-v3.png (6 B)")).toBeTruthy();
  fireEvent.change(within(dialog).getByLabelText("Change note (optional)"), {
    target: { value: "  mit Textur  " },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Upload" }));
  expect(screen.queryByRole("dialog")).toBeNull();

  await within(bar()).findByText("Version 3 created");
  const post = calls.find((c) => c.route === `POST /assets/${HULL.id}/versions`);
  expect(post?.body).toMatchObject({
    note: "mit Textur",
    files: [{ path: "hull-v3.png", role: "main" }],
  });
  expect(within(bar()).getByText("New version of Hull")).toBeTruthy();
  // Die Detailseite lädt neu: Version 3 ist da und wird als aktuelle angezeigt.
  await page.findByText("Showing version 3 (current)");
  const versions = within(page.getByRole("region", { name: "Versions" }));
  expect(versions.getAllByRole("listitem")).toHaveLength(3);
  expect(versions.getByText("mit Textur")).toBeTruthy();
  expect(routes(calls)).not.toContain("POST /assets");
});

test("die Schaltfläche „Upload new version“ wählt genau eine Datei; ohne Notiz bleibt sie leer", async () => {
  const { calls, page } = await detailPage();
  const picker = document.querySelector<HTMLInputElement>("input[type=file]");
  expect(picker?.multiple).toBe(false);
  expect(page.getByRole("button", { name: "Upload new version" })).toBeTruthy();

  fireEvent.change(picker as HTMLInputElement, { target: { files: [file("v3.png")] } });
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Upload" }));

  await within(bar()).findByText("Version 3 created");
  const body = calls.find((c) => c.route === `POST /assets/${HULL.id}/versions`)?.body;
  expect(body).not.toHaveProperty("note");
});

test("mehrere Dateien auf der Detailseite: Hinweis, kein Dialog, kein Upload", async () => {
  const { calls, page } = await detailPage();

  drop(file("a.png"), file("b.png"));

  expect((await page.findByRole("alert")).textContent).toContain("Please drop a single file");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("region", { name: "Uploads" })).toBeNull();
  expect(routes(calls)).not.toContain("PUT /blobs");
});

test("Abbrechen im Dialog lädt nichts hoch", async () => {
  const { calls } = await detailPage();
  drop(file("a.png"));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(routes(calls)).not.toContain("PUT /blobs");
});

test("Uploads laufen weiter, wenn man zwischen den Seiten wechselt", async () => {
  const blocked = gate();
  const calls = fakeServer({
    loggedIn: true,
    projects: [MOON],
    assets: [HULL],
    versions: { [HULL.id]: [V1, V2] },
    uploadsBlocked: blocked.promise,
  });
  const router = renderApp("/p/moon-base");
  const page = await main();
  await waitFor(() => expect(castNames()).toContain("Hull"));

  drop(file("neu.png"));
  await within(bar()).findByRole("progressbar");
  fireEvent.click(page.getByRole("link", { name: "Hull" }));
  await screen.findByRole("heading", { name: "Hull", level: 1 });
  expect(within(bar()).getByRole("progressbar")).toBeTruthy();

  blocked.release();
  await within(bar()).findByText("1 file uploaded");
  expect(routes(calls)).toContain("POST /assets");
  expect(router.state.location.pathname).toBe("/p/moon-base/a/hull");
});

/** Öffnet das Benutzermenü und wählt „Sign out“. */
async function chooseSignOut() {
  fireEvent.keyDown(screen.getByRole("button", { name: "User menu" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Sign out" }));
}

test("Abmelden mit laufendem Upload fragt nach; „Stay signed in“ und Esc lassen den Upload weiterlaufen", async () => {
  const blocked = gate();
  const { calls } = await projectPage({ loggedIn: true, uploadsBlocked: blocked.promise });
  drop(file("a.png"));
  await within(bar()).findByRole("progressbar");

  await chooseSignOut();
  const dialog = await screen.findByRole("dialog", { name: "Sign out?" });
  expect(
    within(dialog).getByText("Uploads are still running. Signing out cancels them."),
  ).toBeTruthy();
  // Die Rückfrage steht allein; noch ist nichts abgemeldet.
  expect(routes(calls)).not.toContain("POST /auth/logout");

  // Esc und „Stay signed in“ schließen die Rückfrage, ohne etwas zu ändern; der Fokus kehrt zum Benutzermenü zurück.
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await chooseSignOut();
  fireEvent.click(await screen.findByRole("button", { name: "Stay signed in" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "User menu" })),
  );
  expect(routes(calls)).not.toContain("POST /auth/logout");
  expect(within(bar()).getByRole("progressbar")).toBeTruthy(); // der Upload läuft noch

  // Der Upload läuft weiter und wird fertig; die Seite bleibt, der Benutzer angemeldet.
  blocked.release();
  await within(bar()).findByText("1 file uploaded");
  expect(routes(calls)).toContain("POST /assets");
  expect(routes(calls)).not.toContain("POST /auth/logout");
  expect(screen.getByRole("heading", { name: "Moon Base", level: 1 })).toBeTruthy();
});

test("Abmelden mit laufendem Upload: Bestätigen bricht den Upload ab und meldet ab", async () => {
  const blocked = gate();
  const { calls } = await projectPage({ loggedIn: true, uploadsBlocked: blocked.promise });
  drop(file("a.png"));
  await within(bar()).findByRole("progressbar");

  await chooseSignOut();
  const dialog = await screen.findByRole("dialog", { name: "Sign out?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Sign out and cancel uploads" }));

  await screen.findByRole("heading", { name: "Sign in" });
  expect(routes(calls)).toContain("POST /auth/logout");
  expect(screen.queryByRole("region", { name: "Uploads" })).toBeNull();
  // Der abgebrochene Upload kommt nicht mehr beim Server an, auch wenn dessen Antwort jetzt frei wäre.
  blocked.release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(routes(calls)).not.toContain("POST /assets");
});

const MB = 1024 * 1024;
/** Über der Grenze für direkte Uploads (8 MB): geht fortsetzbar über tus, mit Adresse im localStorage. */
const bigFile = (name = "big.bin") =>
  new File([new Uint8Array(9 * MB)], name, { type: "application/octet-stream", lastModified: 1 });
const resumeKeys = () => Object.keys(localStorage).filter((key) => key.includes(".upload."));

test("Abmelden mit laufendem tus-Upload: erst verwirft der Server ihn, dann wird abgemeldet; kein Resume-Schlüssel bleibt", async () => {
  const blocked = gate();
  const { calls } = await projectPage({ loggedIn: true, uploadsBlocked: blocked.promise });
  localStorage.setItem("kiste.user.u1.recent", "[]");
  localStorage.setItem("kiste.user.u2.upload.fremd", JSON.stringify({ url: "/x", at: Date.now() }));
  drop(bigFile());
  await waitFor(() => expect(routes(calls)).toContain("PATCH /uploads/u1"));
  expect(resumeKeys()).toContainEqual(expect.stringMatching(/^kiste\.user\.u1\.upload\.big\.bin:/));

  await chooseSignOut();
  const dialog = await screen.findByRole("dialog", { name: "Sign out?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Sign out and cancel uploads" }));
  await screen.findByRole("heading", { name: "Sign in" });

  const order = routes(calls).filter(
    (r) => r === "DELETE /uploads/u1" || r === "POST /auth/logout",
  );
  expect(order).toEqual(["DELETE /uploads/u1", "POST /auth/logout"]);
  // Die Schlüssel des Benutzers sind weg; die eines anderen und „Zuletzt angesehen“ bleiben.
  expect(resumeKeys()).toEqual(["kiste.user.u2.upload.fremd"]);
  expect(localStorage.getItem("kiste.user.u1.recent")).toBe("[]");
});

/** Eine Projektseite mit einem tus-Upload, dessen zweiter Abschnitt mit 500 scheitert: Er steht im Zustand `error`. */
async function failedBigUpload() {
  const calls = fakeServer({
    loggedIn: true,
    projects: [MOON],
    assets: [],
    intercept: ({ route, nth }) =>
      route === "PATCH /uploads/u1" && nth === 2 ? "fail" : undefined,
  });
  renderApp("/p/moon-base");
  const page = await main();
  await page.findByText("No assets in this project yet");
  drop(bigFile());
  await within(bar()).findByRole("button", { name: "Try again: big.bin" }, { timeout: 5000 });
  expect(resumeKeys()).toHaveLength(1);
  return calls;
}

test("einen fehlgeschlagenen tus-Upload verwerfen (✕): verworfen auf dem Server und im localStorage", async () => {
  const calls = await failedBigUpload();
  fireEvent.click(within(bar()).getByRole("button", { name: "Dismiss big.bin" }));
  await waitFor(() => expect(routes(calls)).toContain("DELETE /uploads/u1"));
  expect(resumeKeys()).toEqual([]);
  expect(screen.queryByRole("region", { name: "Uploads" })).toBeNull();
});

test("Abmelden mit einem fehlgeschlagenen tus-Upload: ohne Rückfrage, aber erst verworfen, dann abgemeldet", async () => {
  const calls = await failedBigUpload();
  await chooseSignOut();
  await screen.findByRole("heading", { name: "Sign in" });
  const order = routes(calls).filter(
    (r) => r === "DELETE /uploads/u1" || r === "POST /auth/logout",
  );
  expect(order).toEqual(["DELETE /uploads/u1", "POST /auth/logout"]);
  expect(resumeKeys()).toEqual([]);
});

test.each([
  [
    "Server nicht erreichbar",
    "offline" as const,
    "No connection to the server. Check your connection and try again.",
  ],
  ["Server antwortet mit 500", "failing" as const, "Internal server error"],
])(
  "Abmelden scheitert (%s): Meldung im Dialog, man bleibt angemeldet; die Uploads sind schon abgebrochen; „Try again“ meldet ab",
  async (_name, broken, reason) => {
    const blocked = gate();
    const state: Parameters<typeof fakeServer>[0] = {
      loggedIn: true,
      projects: [MOON],
      assets: [],
      uploadsBlocked: blocked.promise,
      [broken]: ["POST /auth/logout"],
    };
    const calls = fakeServer(state);
    const router = renderApp("/p/moon-base");
    const page = await main();
    await page.findByText("No assets in this project yet");
    drop(file("a.png"));
    await within(bar()).findByRole("progressbar");

    await chooseSignOut();
    const confirm = await screen.findByRole("dialog", { name: "Sign out?" });
    fireEvent.click(within(confirm).getByRole("button", { name: "Sign out and cancel uploads" }));

    const dialog = await screen.findByRole("dialog", { name: "Sign-out failed" });
    expect(within(dialog).getByRole("alert").textContent).toBe(
      `${reason} The uploads have already been cancelled.`,
    );
    // Angemeldet, auf derselben Seite (hinter dem Dialog); der Upload ist abgebrochen und kommt nicht mehr an.
    const hidden = { hidden: true };
    expect(router.state.location.pathname).toBe("/p/moon-base");
    expect(screen.getByRole("heading", { name: "Moon Base", level: 1, ...hidden })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Sign in", ...hidden })).toBeNull();
    expect(screen.queryByRole("region", { name: "Uploads", ...hidden })).toBeNull();
    blocked.release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(routes(calls)).not.toContain("POST /assets");

    // „Close“ schließt nur; der Fokus kehrt zum Benutzermenü zurück.
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "User menu" })),
    );

    // Noch einmal: wieder die Meldung (die Uploads bleiben darin genannt); ist der Server zurück, meldet „Try again“ ab.
    await chooseSignOut();
    const again = await screen.findByRole("dialog", { name: "Sign-out failed" });
    expect(within(again).getByRole("alert").textContent).toBe(reason);
    state[broken] = [];
    fireEvent.click(within(again).getByRole("button", { name: "Try again" }));
    await screen.findByRole("heading", { name: "Sign in" });
    expect(routes(calls).filter((r) => r === "POST /auth/logout")).toHaveLength(3);
  },
);

test("Abmelden ohne laufenden Upload fragt nicht nach, auch nicht mit fertigen in der Leiste", async () => {
  const { calls } = await projectPage();
  drop(file("a.png"));
  await within(bar()).findByText("1 file uploaded");

  await chooseSignOut();
  await screen.findByRole("heading", { name: "Sign in" });
  expect(routes(calls)).toContain("POST /auth/logout");
});

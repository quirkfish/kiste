import type { UserRef } from "@kiste/api";
import { COMMENTS_MAX_PAGE_SIZE } from "@kiste/core";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, expect, test } from "vitest";
import { asRole } from "./test-roles";
import {
  type Call,
  CONFLICT_MESSAGE,
  comment,
  type FakeState,
  fakeServer,
  hit,
  project,
  refetchOnce,
  renderApp,
  version,
} from "./test-utils";

const SPACE = project("space-boys", { name: "Space Boys" });
const HULL = hit("space-boys", "Hull", { currentVersion: 2, openComments: 2 });
const V1 = version(HULL.id, 1, { note: "first sketch" });
const V2 = version(HULL.id, 2, { note: "with texture" });

const RAINER = { id: "u1", handle: "rainer", name: "Rainer", kind: "human" } as const;
const ANNA = { id: "u3", handle: "anna", name: "Anna Schmidt", kind: "human" } as const;
const COMFY = { id: "u2", handle: "comfy-bot", name: "ComfyUI Bot", kind: "agent" } as const;
const USERS: UserRef[] = [ANNA, COMFY, RAINER];

const BODY_1 = "Der Rumpf ist **zu dunkel**, @rainer bitte prüfen.";
// Version 1: ein offener Thread mit Antwort eines Agenten, dazu ein erledigter, den die Version 2 behebt.
const C1 = comment(HULL.id, "c1", {
  version: 1,
  author: ANNA,
  body: BODY_1,
  mentions: ["rainer"],
  createdAt: "2026-01-03T10:00:00.000Z",
});
const C2 = comment(HULL.id, "c2", {
  version: 1,
  parentId: "c1",
  author: COMFY,
  body: "Neu gerendert, mehr Licht.",
  createdAt: "2026-01-03T11:00:00.000Z",
});
const C5 = comment(HULL.id, "c5", {
  version: 1,
  author: ANNA,
  body: "Logo fehlt",
  state: "resolved",
  resolvedBy: null,
  resolvedAt: "2026-01-04T09:00:00.000Z",
  resolvedInVersion: 2,
  createdAt: "2026-01-03T12:00:00.000Z",
});
// Version 2: ein eigener offener Kommentar und ein erledigter des Admin-Tokens.
const C3 = comment(HULL.id, "c3", {
  version: 2,
  author: RAINER,
  body: "Textur sieht gut aus.",
  createdAt: "2026-01-04T10:00:00.000Z",
});
const C4 = comment(HULL.id, "c4", {
  version: 2,
  author: null,
  body: "Kante links ausgefranst",
  state: "resolved",
  resolvedBy: ANNA,
  resolvedAt: "2026-01-04T11:00:00.000Z",
  createdAt: "2026-01-04T10:30:00.000Z",
});
const COMMENTS = [C1, C2, C5, C3, C4];

afterEach(cleanup);

const server = (extra: Partial<FakeState> = {}) =>
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [HULL],
    versions: { [HULL.id]: [V1, V2] },
    comments: COMMENTS,
    users: USERS,
    ...extra,
  });

const main = async () => within(await screen.findByRole("main"));
/** Öffnet die Detailseite und wartet, bis das Panel „Kommentare“ geladen ist. */
async function open(path = "/p/space-boys/a/hull", extra: Partial<FakeState> = {}) {
  const calls = server(extra);
  const router = renderApp(path);
  const page = await main();
  await page.findByRole("heading", { name: "Hull", level: 1 });
  const comments = within(await page.findByRole("region", { name: "Comments" }));
  await waitFor(() => expect(comments.queryByRole("status", { name: "Loading …" })).toBeNull());
  return { calls, router, page, comments };
}
/** Der Thread, in dem dieser Text (oder dieses Element) steht, auch der einer Antwort. */
function thread(text: string | RegExp | HTMLElement) {
  const element = text instanceof HTMLElement ? text : screen.getByText(text);
  const item = element.closest("li");
  const root =
    item?.parentElement?.getAttribute("aria-label") === "Replies"
      ? item.parentElement.closest("li")
      : item;
  return within(root as HTMLElement);
}
const calls = (all: Call[], route: string) => all.filter((c) => c.route === route);
const field = (name = "New comment") =>
  screen.getByRole("combobox", { name }) as HTMLTextAreaElement;
const write = (value: string, name?: string) =>
  fireEvent.change(field(name), { target: { value } });
const press = (target: Element, init: KeyboardEventInit) =>
  fireEvent.keyDown(target, { bubbles: true, cancelable: true, ...init });
/** Der Löschen-Knopf der Rückfrage (daneben stehen die „Löschen“ der Kommentare selbst). */
const confirmDelete = (t: ReturnType<typeof within>) =>
  within(t.getByText(/Delete this comment/).parentElement as HTMLElement).getByRole("button", {
    name: "Delete",
  });
const asset = `/assets/${HULL.id}/comments`;
const writeButton = (comments: ReturnType<typeof within>) =>
  comments.getByRole("button", { name: /Write a comment/ });

// Der erste Test der Datei lädt die Routen-Chunks kalt; auf dem NAS-Runner (viel langsamer, alle Dateien parallel)
// braucht er dafür mehrere Sekunden. Darum ein großzügiges Timeout; die 5 s des Standards bleiben für alle anderen.
test("zeigt die Threads der angezeigten Version; erledigte sind eingeklappt, andere Versionen nur ein Hinweis", async () => {
  const { comments } = await open();

  const openList = comments.getByRole("list", { name: "Open threads and status changes" });
  expect(within(openList).getAllByRole("listitem")).toHaveLength(1);
  expect(await comments.findByText("Textur sieht gut aus.")).toBeTruthy();
  // Autor mit Art (für Screenreader), Zeit und Versionsbezug.
  const mine = thread("Textur sieht gut aus.");
  expect(mine.getByText("Rainer")).toBeTruthy();
  expect(mine.getByText("(Person)")).toBeTruthy();
  expect(mine.getByText("Version 2")).toBeTruthy();
  expect(mine.getByText(/2026/).tagName).toBe("TIME");
  // Die Threads der Version 1 stehen nicht da, aber der Hinweis darauf.
  expect(comments.queryByText(/Rumpf/)).toBeNull();
  expect(comments.getByText("1 open thread on other versions.")).toBeTruthy();

  // Erledigtes ist zu, bis man es aufklappt.
  const toggle = comments.getByRole("button", { name: "1 resolved thread" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(comments.queryByText("Kante links ausgefranst")).toBeNull();
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  const resolved = thread(await comments.findByText("Kante links ausgefranst"));
  // Ohne Benutzer kam der Kommentar vom Admin-Token; erledigt hat ihn Anna.
  expect(resolved.getAllByText("Admin token")).toHaveLength(1);
  expect(resolved.getByText("Resolved by")).toBeTruthy();
  expect(resolved.getByText("Anna Schmidt")).toBeTruthy();
  expect(resolved.getByRole("button", { name: "Reopen" })).toBeTruthy();
  expect(resolved.queryByRole("button", { name: "Reply" })).toBeNull();
  fireEvent.click(toggle);
  expect(comments.queryByText("Kante links ausgefranst")).toBeNull();
}, 30_000);

test("Version 1 über die Adresse: Thread mit Antwort, Mensch und Agent, Erwähnung als Text", async () => {
  const { comments } = await open("/p/space-boys/a/hull?v=1");

  const t = thread(await comments.findByText("zu dunkel"));
  expect(t.getByText("zu dunkel").tagName).toBe("STRONG");
  // Der Mensch mit Namen (Handle im Titel), der Agent mit seiner Art.
  expect(t.getByText("Anna Schmidt").parentElement?.getAttribute("title")).toBe("@anna");
  expect(t.getByText("Anna Schmidt").nextElementSibling?.textContent).toBe("(Person)");
  const replies = t.getByRole("list", { name: "Replies" });
  expect(within(replies).getByText("ComfyUI Bot")).toBeTruthy();
  expect(within(replies).getByText("(Agent)")).toBeTruthy();
  expect(within(replies).getByText("ComfyUI Bot").parentElement?.getAttribute("title")).toBe(
    "@comfy-bot",
  );
  // @rainer ist hervorgehoben, aber weder Link noch Eingabe.
  const mention = t.getByText("@rainer");
  expect(mention.tagName).toBe("SPAN");
  expect(mention.className).toContain("mention");
  expect(mention.closest("a")).toBeNull();
  // Die angezeigte Version steht als Text, die erledigte Version 2 ist ein Link dorthin.
  expect(t.getByText("Version 1").closest("a")).toBeNull();
  fireEvent.click(comments.getByRole("button", { name: "1 resolved thread" }));
  const done = thread(await comments.findByText("Logo fehlt"));
  expect(done.getByText("fixed in")).toBeTruthy();
  expect(done.getByRole("link", { name: "Version 2" }).getAttribute("href")).toBe(
    // Der Link bleibt in den Kommentaren (Reiter, ADR 0029).
    "/p/space-boys/a/hull?v=2&tab=comments",
  );
  expect(done.getByText("Admin token")).toBeTruthy(); // erledigt ohne Benutzer
});

test("„Alle Versionen“ zeigt die Threads aller Versionen mit Link zur jeweiligen Version", async () => {
  const { comments } = await open();
  await comments.findByText("Textur sieht gut aus.");

  fireEvent.click(comments.getByRole("checkbox", { name: "All versions" }));
  const old = thread(await comments.findByText("zu dunkel"));
  expect(comments.getByText("Textur sieht gut aus.")).toBeTruthy();
  expect(old.getByRole("link", { name: "Version 1" }).getAttribute("href")).toBe(
    "/p/space-boys/a/hull?v=1&tab=comments",
  );
  expect(thread("Textur sieht gut aus.").getByText("Version 2").closest("a")).toBeNull();
  // Der Hinweis auf andere Versionen entfällt, erledigte Threads aller Versionen stehen im Einklapper.
  expect(comments.queryByText(/other versions/)).toBeNull();
  expect(comments.getByRole("button", { name: "2 resolved threads" })).toBeTruthy();

  fireEvent.click(comments.getByRole("checkbox", { name: "All versions" }));
  expect(comments.queryByText("zu dunkel")).toBeNull();
});

test("ohne Kommentare steht ein Hinweis da; mit dem Umschalter für alle Versionen ein anderer", async () => {
  const { comments } = await open("/p/space-boys/a/hull", { comments: [] });
  expect(await comments.findByText("No comments on version 2 yet.")).toBeTruthy();
  expect(comments.queryByRole("list", { name: "Open threads and status changes" })).toBeNull();
  fireEvent.click(comments.getByRole("checkbox", { name: "All versions" }));
  expect(comments.getByText("No comments yet.")).toBeTruthy();
});

test("kommentieren: Editor mit Fokus, Kommentar zur angezeigten Version, danach wieder zu", async () => {
  const { comments, calls: all } = await open();
  const before = calls(all, "GET /assets/by-ref").length;

  const button = writeButton(comments);
  expect(button.getAttribute("aria-keyshortcuts")).toBe("c");
  fireEvent.click(button);
  await waitFor(() => expect(document.activeElement).toBe(field()));
  expect(comments.getByText(/Comment on version 2\./)).toBeTruthy();
  expect(comments.queryByRole("button", { name: /Write a comment/ })).toBeNull();
  // Leer lässt sich nichts abschicken.
  const submit = comments.getByRole("button", { name: "Comment" }) as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
  write("   ");
  expect(submit.disabled).toBe(true);

  write("  Schöne Kanten.  ");
  expect(submit.disabled).toBe(false);
  fireEvent.click(submit);

  const added = thread(await comments.findByText("Schöne Kanten.", { selector: "p" }));
  expect(calls(all, `POST ${asset}`).map((c) => c.body)).toEqual([
    { body: "Schöne Kanten.", version: 2 },
  ]);
  expect(added.getByText("Rainer")).toBeTruthy();
  // Der Editor ist zu, der Fokus kehrt zur Schaltfläche zurück.
  await waitFor(() => expect(screen.queryByRole("combobox", { name: "New comment" })).toBeNull());
  expect(document.activeElement).toBe(writeButton(comments));
  // Kommentare und Asset (Zähler für die Liste) sind neu geladen.
  expect(calls(all, `GET ${asset}`).length).toBeGreaterThanOrEqual(2);
  expect(calls(all, "GET /assets/by-ref").length).toBeGreaterThan(before);
});

test("Abbrechen verwirft den Entwurf und gibt den Fokus zurück; ein Fehler lässt den Text stehen", async () => {
  const { comments } = await open("/p/space-boys/a/hull", {
    failing: [`POST ${asset}`],
  });

  fireEvent.click(writeButton(comments));
  write("Entwurf");
  fireEvent.click(comments.getByRole("button", { name: "Comment" }));
  // Der Server antwortet mit 500: Meldung im Formular, der Text bleibt.
  expect((await comments.findByRole("alert")).textContent).toBe("Internal server error");
  expect(field().value).toBe("Entwurf");
  expect((comments.getByRole("button", { name: "Comment" }) as HTMLButtonElement).disabled).toBe(
    false,
  );

  fireEvent.click(comments.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("combobox", { name: "New comment" })).toBeNull();
  expect(document.activeElement).toBe(writeButton(comments));
  // Ein neuer Editor beginnt leer und ohne die alte Meldung.
  fireEvent.click(writeButton(comments));
  expect(field().value).toBe("");
  expect(comments.queryByRole("alert")).toBeNull();
});

test("antworten: Antwort an den Wurzelkommentar, ohne eigene Version", async () => {
  const { comments, calls: all } = await open();
  await comments.findByText("Textur sieht gut aus.");

  const t = thread("Textur sieht gut aus.");
  fireEvent.click(t.getByRole("button", { name: "Reply" }));
  await waitFor(() => expect(document.activeElement).toBe(field("Reply")));
  write("Danke!", "Reply");
  fireEvent.click(t.getByRole("button", { name: "Reply" }));

  const replies = within(await t.findByRole("list", { name: "Replies" }));
  expect(replies.getByText("Danke!")).toBeTruthy();
  expect(calls(all, `POST ${asset}`).map((c) => c.body)).toEqual([
    { body: "Danke!", parentId: "c3" },
  ]);
  expect(replies.getByText("Rainer")).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("combobox", { name: "Reply" })).toBeNull());
  expect(document.activeElement).toBe(t.getByRole("button", { name: "Reply" }));
});

test("eigene Kommentare bearbeiten: Änderung, Marke „bearbeitet“, Abbrechen und Esc", async () => {
  const { comments, calls: all } = await open("/p/space-boys/a/hull", asRole("editor"));
  const t = thread(await comments.findByText("Textur sieht gut aus."));

  fireEvent.click(t.getByRole("button", { name: "Edit" }));
  await waitFor(() => expect(document.activeElement).toBe(field("Edit comment")));
  expect(field("Edit comment").value).toBe("Textur sieht gut aus.");
  expect(field("Edit comment").selectionStart).toBe("Textur sieht gut aus.".length);
  // Unverändert schließt Esc, mit Änderung nicht (der Entwurf bliebe sonst ohne Rückfrage auf der Strecke).
  press(field("Edit comment"), { key: "Escape" });
  expect(screen.queryByRole("combobox", { name: "Edit comment" })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(t.getByRole("button", { name: "Edit" })));

  fireEvent.click(t.getByRole("button", { name: "Edit" }));
  write("Textur sieht sehr gut aus.", "Edit comment");
  press(field("Edit comment"), { key: "Escape" });
  expect(field("Edit comment").value).toBe("Textur sieht sehr gut aus.");
  fireEvent.click(t.getByRole("button", { name: "Cancel" }));
  expect(t.getByText("Textur sieht gut aus.")).toBeTruthy();
  expect(calls(all, "PATCH /comments/c3")).toHaveLength(0);

  fireEvent.click(t.getByRole("button", { name: "Edit" }));
  write("Textur sieht sehr gut aus.", "Edit comment");
  fireEvent.click(t.getByRole("button", { name: "Save" }));
  expect(await t.findByText("Textur sieht sehr gut aus.", { selector: "p" })).toBeTruthy();
  expect(calls(all, "PATCH /comments/c3").map((c) => c.body)).toEqual([
    { body: "Textur sieht sehr gut aus." },
  ]);
  expect(t.getByText("edited")).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(t.getByRole("button", { name: "Edit" })));
});

test("Speichern ohne Änderung schickt nichts an den Server (auch bei Zeilenumbruch am Ende)", async () => {
  const mine = comment(HULL.id, "c6", { version: 2, author: RAINER, body: "Nur ein Satz.\n" });
  const { comments, calls: all } = await open("/p/space-boys/a/hull", { comments: [mine] });
  const t = thread(await comments.findByText("Nur ein Satz."));

  fireEvent.click(t.getByRole("button", { name: "Edit" }));
  fireEvent.click(t.getByRole("button", { name: "Save" }));
  expect(screen.queryByRole("combobox", { name: "Edit comment" })).toBeNull();
  expect(calls(all, "PATCH /comments/c6")).toHaveLength(0);
  expect(t.queryByText("edited")).toBeNull();
});

test("fremde Kommentare ändern nur Admins; Erledigen und Antworten dürfen alle", async () => {
  const { comments } = await open("/p/space-boys/a/hull?v=1", asRole("editor"));
  const foreign = thread(await comments.findByText("zu dunkel"));
  expect(foreign.queryByRole("button", { name: "Edit" })).toBeNull();
  expect(foreign.queryByRole("button", { name: "Delete" })).toBeNull();
  expect(foreign.getByRole("button", { name: "Reply" })).toBeTruthy();
  expect(foreign.getByRole("button", { name: "Resolve" })).toBeTruthy();
  cleanup();

  const admin = await open("/p/space-boys/a/hull?v=1");
  const t = thread(await admin.comments.findByText("zu dunkel"));
  // Der Admin ändert beide Kommentare des Threads: Wurzel und Antwort.
  expect(t.getAllByRole("button", { name: "Edit" })).toHaveLength(2);
  expect(t.getAllByRole("button", { name: "Delete" })).toHaveLength(2);
});

test("„bearbeitet von“: fremde Bearbeitung mit Namen, eigene und ohne Urheber nur „bearbeitet“, unbearbeitet nichts", async () => {
  const EDITED = "2026-01-05T09:00:00.000Z";
  const items = [
    comment(HULL.id, "e1", {
      version: 2,
      author: ANNA,
      body: "Moderiert",
      editedAt: EDITED,
      editedBy: RAINER,
      createdAt: "2026-01-04T10:00:00.000Z",
    }),
    comment(HULL.id, "e2", {
      version: 2,
      author: ANNA,
      body: "Selbst geändert",
      editedAt: EDITED,
      editedBy: ANNA,
      createdAt: "2026-01-04T10:10:00.000Z",
    }),
    comment(HULL.id, "e3", {
      version: 2,
      author: ANNA,
      body: "Ohne Urheber geändert",
      editedAt: EDITED,
      editedBy: null,
      createdAt: "2026-01-04T10:20:00.000Z",
    }),
    comment(HULL.id, "e4", {
      version: 2,
      author: ANNA,
      body: "Unverändert",
      createdAt: "2026-01-04T10:30:00.000Z",
    }),
    // Eine Antwort, die ein Admin geändert hat: dieselbe Angabe.
    comment(HULL.id, "e5", {
      version: 2,
      parentId: "e4",
      author: COMFY,
      body: "Antwort, moderiert",
      editedAt: EDITED,
      editedBy: RAINER,
      createdAt: "2026-01-04T10:40:00.000Z",
    }),
  ];
  const { comments } = await open("/p/space-boys/a/hull", { comments: items });
  const meta = (text: string) =>
    within(
      (comments.getByText(text).closest("div.grid") as HTMLElement).querySelector(
        "p",
      ) as HTMLElement,
    );
  await comments.findByText("Moderiert");
  const moderated = meta("Moderiert").getByText("edited by Rainer");
  expect(moderated.getAttribute("title")).toMatch(/2026/);
  expect(meta("Selbst geändert").getByText("edited")).toBeTruthy();
  expect(meta("Selbst geändert").queryByText(/edited by/)).toBeNull();
  expect(meta("Ohne Urheber geändert").getByText("edited")).toBeTruthy();
  expect(meta("Ohne Urheber geändert").queryByText(/edited by/)).toBeNull();
  expect(meta("Unverändert").queryByText(/edited/)).toBeNull();
  expect(meta("Antwort, moderiert").getByText("edited by Rainer")).toBeTruthy();
  cleanup();

  await i18n.changeLanguage("de");
  try {
    server({ comments: items });
    renderApp("/p/space-boys/a/hull");
    const page = await main();
    const de = within(await page.findByRole("region", { name: "Kommentare" }));
    await de.findByText("Moderiert");
    expect(de.getAllByText("bearbeitet von Rainer")).toHaveLength(2);
    expect(de.getAllByText("bearbeitet")).toHaveLength(2);
  } finally {
    await i18n.changeLanguage("en");
  }
});

test("bearbeitet ein Admin einen fremden Kommentar, steht danach „bearbeitet von“ mit seinem Namen", async () => {
  const { comments } = await open("/p/space-boys/a/hull?v=1");
  const t = thread(await comments.findByText("zu dunkel"));
  fireEvent.click(t.getAllByRole("button", { name: "Edit" })[0] as HTMLElement);
  write("Der Rumpf ist etwas dunkel.", "Edit comment");
  fireEvent.click(t.getByRole("button", { name: "Save" }));
  expect(await t.findByText("edited by Rainer")).toBeTruthy();
});

test("löschen fragt nach; Abbrechen behält den Kommentar, Bestätigen löscht ihn samt Antworten", async () => {
  const { comments, calls: all } = await open("/p/space-boys/a/hull?v=1");
  const t = thread(await comments.findByText("zu dunkel"));

  fireEvent.click(t.getAllByRole("button", { name: "Delete" })[0] as HTMLElement);
  // Beim Öffnen steht der Fokus auf „Abbrechen“, und die Frage nennt die Antworten, die mitgehen.
  expect(t.getByText("Delete this comment with 1 reply?")).toBeTruthy();
  await waitFor(() =>
    expect(document.activeElement).toBe(t.getByRole("button", { name: "Cancel" })),
  );
  fireEvent.click(t.getByRole("button", { name: "Cancel" }));
  expect(t.queryByText(/Delete this comment/)).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toBe(t.getAllByRole("button", { name: "Delete" })[0]),
  );
  expect(calls(all, "DELETE /comments/c1")).toHaveLength(0);

  fireEvent.click(t.getAllByRole("button", { name: "Delete" })[0] as HTMLElement);
  fireEvent.click(confirmDelete(t));
  await waitFor(() => expect(comments.queryByText("zu dunkel")).toBeNull());
  expect(calls(all, "DELETE /comments/c1")).toHaveLength(1);
  expect(comments.queryByText("Neu gerendert, mehr Licht.")).toBeNull();
  // Der gelöschte Thread nimmt den Fokus mit; er geht zur Schaltfläche für neue Kommentare.
  await waitFor(() => expect(document.activeElement).toBe(writeButton(comments)));
});

test("löschen mit Antworten anderer: 409 vom Server, die Meldung steht übersetzt im Thread, der Kommentar bleibt", async () => {
  const own = comment(HULL.id, "c6", { version: 2, author: RAINER, body: "Mein Wurzelkommentar" });
  const reply = comment(HULL.id, "c7", {
    version: 2,
    parentId: "c6",
    author: ANNA,
    body: "Antwort von Anna",
  });
  const { comments, calls: all } = await open("/p/space-boys/a/hull", {
    ...asRole("editor"),
    comments: [own, reply],
  });
  const t = thread(await comments.findByText("Mein Wurzelkommentar"));

  fireEvent.click(t.getAllByRole("button", { name: "Delete" })[0] as HTMLElement);
  fireEvent.click(confirmDelete(t));

  // Nicht der (deutsche) Text des Servers und nicht der allgemeine Konflikttext, sondern der eigene, in beiden Sprachen.
  const alert = await t.findByRole("alert");
  expect(alert.textContent).toBe(
    "This comment has replies from others; only an admin can delete it.",
  );
  expect(alert.textContent).not.toBe(CONFLICT_MESSAGE);
  try {
    await act(() => i18n.changeLanguage("de"));
    expect(t.getByRole("alert").textContent).toBe(
      "Dieser Kommentar hat Antworten anderer; nur ein Admin kann ihn löschen.",
    );
  } finally {
    await act(() => i18n.changeLanguage("en"));
  }
  expect(calls(all, "DELETE /comments/c6")).toHaveLength(1);
  // Nichts ist gelöscht, die Nachfrage ist zu, und der Fokus ist wieder bei „Löschen“.
  expect(t.getByText("Mein Wurzelkommentar")).toBeTruthy();
  expect(t.getByText("Antwort von Anna")).toBeTruthy();
  expect(t.queryByText(/Delete this comment/)).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toBe(t.getAllByRole("button", { name: "Delete" })[0]),
  );
});

test("erledigen ohne spätere Version geht mit einem Tipp; wieder öffnen holt den Thread zurück", async () => {
  const { comments, calls: all } = await open();
  const t = thread(await comments.findByText("Textur sieht gut aus."));

  fireEvent.click(t.getByRole("button", { name: "Resolve" }));
  await waitFor(() => expect(comments.queryByText("Textur sieht gut aus.")).toBeNull());
  expect(calls(all, "POST /comments/c3/resolve").map((c) => c.body)).toEqual([{}]);
  await waitFor(() => expect(document.activeElement).toBe(writeButton(comments)));
  expect(comments.queryByRole("list", { name: "Open threads and status changes" })).toBeNull();

  // Jetzt unter „erledigt“, mit Wer und Wann; wieder öffnen bringt ihn zurück.
  fireEvent.click(comments.getByRole("button", { name: "2 resolved threads" }));
  const resolved = thread(await comments.findByText("Textur sieht gut aus."));
  expect(resolved.getByText("Resolved by")).toBeTruthy();
  fireEvent.click(resolved.getByRole("button", { name: "Reopen" }));
  await waitFor(() =>
    expect(
      within(comments.getByRole("list", { name: "Open threads and status changes" })).getByText(
        "Textur sieht gut aus.",
      ),
    ).toBeTruthy(),
  );
  expect(calls(all, "POST /comments/c3/reopen")).toHaveLength(1);
  expect(comments.getByRole("button", { name: "1 resolved thread" })).toBeTruthy();
});

test("erledigen mit späteren Versionen: wahlweise die Version, die es behebt", async () => {
  const { comments, calls: all } = await open("/p/space-boys/a/hull?v=1");
  const t = thread(await comments.findByText("zu dunkel"));

  fireEvent.click(t.getAllByRole("button", { name: "Resolve" })[0] as HTMLElement);
  // Es gibt eine spätere Version: erst die Wahl, noch nichts gesendet.
  const select = t.getByLabelText("Fixed in") as HTMLSelectElement;
  expect([...select.options].map((o) => o.textContent)).toEqual(["Not specified", "Version 2"]);
  expect(calls(all, "POST /comments/c1/resolve")).toHaveLength(0);
  fireEvent.change(select, { target: { value: "2" } });
  fireEvent.click(t.getByRole("button", { name: "Resolve" }));

  await waitFor(() => expect(comments.queryByText("zu dunkel")).toBeNull());
  expect(calls(all, "POST /comments/c1/resolve").map((c) => c.body)).toEqual([{ version: 2 }]);
  fireEvent.click(comments.getByRole("button", { name: "2 resolved threads" }));
  const resolved = thread(await comments.findByText("zu dunkel"));
  expect(resolved.getByRole("link", { name: "Version 2" })).toBeTruthy();
  expect(resolved.getByText("Rainer")).toBeTruthy(); // der Fake erledigt als angemeldeter Benutzer
});

test("Erledigen ohne Auswahl lässt die Version offen; Abbrechen schließt die Wahl", async () => {
  const { comments, calls: all } = await open("/p/space-boys/a/hull?v=1");
  const t = thread(await comments.findByText("zu dunkel"));

  fireEvent.click(t.getAllByRole("button", { name: "Resolve" })[0] as HTMLElement);
  fireEvent.click(t.getByRole("button", { name: "Cancel" }));
  expect(t.queryByLabelText("Fixed in")).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toBe(t.getAllByRole("button", { name: "Resolve" })[0]),
  );

  fireEvent.click(t.getAllByRole("button", { name: "Resolve" })[0] as HTMLElement);
  fireEvent.click(t.getByRole("button", { name: "Resolve" }));
  await waitFor(() => expect(comments.queryByText("zu dunkel")).toBeNull());
  expect(calls(all, "POST /comments/c1/resolve").map((c) => c.body)).toEqual([{}]);
});

test("ein Fehler beim Erledigen steht im Thread; der Thread bleibt offen", async () => {
  const { comments } = await open("/p/space-boys/a/hull", {
    failing: ["POST /comments/c3/resolve"],
  });
  const t = thread(await comments.findByText("Textur sieht gut aus."));
  fireEvent.click(t.getByRole("button", { name: "Resolve" }));
  expect((await t.findByRole("alert")).textContent).toBe("Internal server error");
  expect(t.getByRole("button", { name: "Resolve" })).toBeTruthy();
});

test("@-Vervollständigung: Pfeile wählen, Enter fügt ein, der Cursor steht dahinter", async () => {
  const { comments, calls: all } = await open();
  fireEvent.click(writeButton(comments));
  const input = field();

  // ARIA-Combobox mit Listbox; zu ist sie, solange keine Erwähnung angefangen ist.
  expect(input.getAttribute("aria-autocomplete")).toBe("list");
  expect(input.getAttribute("aria-expanded")).toBe("false");
  const listbox = document.getElementById(input.getAttribute("aria-controls") ?? "") as HTMLElement;
  expect(listbox.getAttribute("role")).toBe("listbox");
  expect(listbox.hidden).toBe(true);

  write("Hallo @");
  const options = await screen.findAllByRole("option");
  expect(options.map((o) => o.textContent)).toEqual([
    "Anna Schmidt@anna(Person)",
    "ComfyUI Bot@comfy-bot(Agent)",
    "Rainer@rainer(Person)",
  ]);
  expect(input.getAttribute("aria-expanded")).toBe("true");
  expect(listbox.hidden).toBe(false);
  expect(screen.getByText("3 suggestions").getAttribute("role")).toBe("status");
  // Die erste Option ist vorgewählt; `aria-activedescendant` zeigt auf die gewählte.
  expect(options.map((o) => o.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
  expect(input.getAttribute("aria-activedescendant")).toBe(options[0]?.id);

  press(input, { key: "ArrowDown" });
  expect(options.map((o) => o.getAttribute("aria-selected"))).toEqual(["false", "true", "false"]);
  expect(input.getAttribute("aria-activedescendant")).toBe(options[1]?.id);
  press(input, { key: "ArrowUp" });
  press(input, { key: "ArrowUp" }); // am Anfang geht es zum Ende
  expect(input.getAttribute("aria-activedescendant")).toBe(options[2]?.id);
  press(input, { key: "ArrowDown" }); // und vom Ende zurück zum Anfang
  expect(input.getAttribute("aria-activedescendant")).toBe(options[0]?.id);

  expect(press(input, { key: "ArrowDown" })).toBe(false); // die Pfeile gehören der Liste, nicht dem Cursor
  expect(press(input, { key: "Enter" })).toBe(false);
  expect(input.value).toBe("Hallo @comfy-bot ");
  await waitFor(() => expect(input.selectionStart).toBe("Hallo @comfy-bot ".length));
  expect(input.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryAllByRole("option")).toHaveLength(0);
  expect(document.activeElement).toBe(input);
  expect(calls(all, "GET /users").length).toBeGreaterThan(0);
});

test("@-Vervollständigung: Tippen grenzt ein (Handle oder Name), Tab fügt ein, Enter ohne Liste macht eine neue Zeile", async () => {
  const { comments } = await open();
  fireEvent.click(writeButton(comments));
  const input = field();

  write("Siehe @ru");
  // Nichts passt: keine Liste, und Enter bleibt dem Textfeld.
  await waitFor(() => expect(input.getAttribute("aria-expanded")).toBe("false"));
  expect(press(input, { key: "Enter" })).toBe(true);

  write("Siehe @comfyui");
  // „comfyui“ ist der Anfang des Namens, nicht des Handles (`comfy-bot`).
  expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual([
    "ComfyUI Bot@comfy-bot(Agent)",
  ]);
  press(input, { key: "Tab" });
  expect(input.value).toBe("Siehe @comfy-bot ");

  // Mitten im Text: Was hinter dem Cursor steht, bleibt.
  write("Hallo @an und weiter");
  input.setSelectionRange(9, 9);
  fireEvent.select(input);
  await screen.findByRole("option", { name: /Anna Schmidt/ });
  press(input, { key: "Enter" });
  expect(input.value).toBe("Hallo @anna und weiter");
  await waitFor(() => expect(input.selectionStart).toBe("Hallo @anna ".length));
});

test("@-Vervollständigung: Esc schließt nur die Liste; Klick fügt ein; eine E-Mail-Adresse löst nichts aus", async () => {
  const { comments } = await open();
  fireEvent.click(writeButton(comments));
  const input = field();

  write("@r");
  await screen.findByRole("option", { name: /Rainer/ });
  expect(press(input, { key: "Escape" })).toBe(false);
  expect(screen.queryAllByRole("option")).toHaveLength(0);
  // Der Editor bleibt, der Text auch, und dieselbe Erwähnung öffnet die Liste nicht neu …
  expect(field().value).toBe("@r");
  write("@ra");
  expect(screen.queryAllByRole("option")).toHaveLength(0);
  // … eine neue schon.
  write("@ra @a");
  const option = await screen.findByRole("option", { name: /Anna Schmidt/ });
  // Klick wählt aus, ohne dass das Feld den Fokus verliert.
  expect(fireEvent.mouseDown(option)).toBe(false);
  fireEvent.click(option);
  expect(input.value).toBe("@ra @anna ");
  expect(document.activeElement).toBe(input);

  write("mail an a@b");
  expect(input.getAttribute("aria-expanded")).toBe("false");
});

test("@-Vervollständigung: Anfragen folgen dem Tippen mit Verzug, nicht jedem Tastendruck", async () => {
  const { comments, calls: all } = await open();
  fireEvent.click(writeButton(comments));

  for (const value of ["@c", "@co", "@com", "@comf"]) write(value);
  await waitFor(() =>
    expect(calls(all, "GET /users").some((c) => c.query.get("prefix") === "comf")).toBe(true),
  );
  const prefixes = calls(all, "GET /users").map((c) => c.query.get("prefix"));
  // Die Zwischenstände („c“, „co“, „com“) gingen nie an den Server.
  expect(prefixes.filter((p) => p && p !== "comf")).toEqual([]);
  expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual([
    "ComfyUI Bot@comfy-bot(Agent)",
  ]);
});

test("Vorschau: Markdown mit hervorgehobener Erwähnung, HTML als Text; zurück zum Text mit Fokus", async () => {
  const { comments } = await open();
  fireEvent.click(writeButton(comments));
  const text = "Hallo @rainer, **fett** <script>window.__pwned = 1</script>";
  write(text);

  const toggle = comments.getByRole("button", { name: "Preview" });
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByRole("combobox", { name: "New comment" })).toBeNull();
  const preview = within(await comments.findByRole("group", { name: "Comment preview" }));
  expect((await preview.findByText("@rainer")).className).toContain("mention");
  expect(preview.getByText("fett").tagName).toBe("STRONG");
  expect(preview.getByText(/<script>window\.__pwned = 1<\/script>/)).toBeTruthy();
  expect(document.querySelector(".markdown script")).toBeNull();
  // Auch aus der Vorschau lässt sich abschicken.
  expect((comments.getByRole("button", { name: "Comment" }) as HTMLButtonElement).disabled).toBe(
    false,
  );

  fireEvent.click(toggle);
  await waitFor(() => expect(document.activeElement).toBe(field()));
  expect(field().value).toBe(text);

  // Leer gibt es nichts zu zeigen.
  write("");
  fireEvent.click(toggle);
  expect(await comments.findByText("Nothing to preview")).toBeTruthy();
});

test("Strg+Enter schickt den Kommentar ab", async () => {
  const { comments, calls: all } = await open();
  fireEvent.click(writeButton(comments));
  write("Per Tastatur");
  press(field(), { key: "Enter", ctrlKey: true });
  await comments.findByText("Per Tastatur", { selector: "p" });
  expect(calls(all, `POST ${asset}`)).toHaveLength(1);
});

const EVIL = `# Titel

<script>window.__pwned = 1</script>

<img src="x" onerror="window.__pwned = 2"> <iframe src="https://evil.example"></iframe>

[a](javascript:window.__pwned=3) [b](https://example.com/doku) ![Pixel](https://tracker.example/pixel.png)

<a href="javascript:window.__pwned=4" onclick="window.__pwned=5">html link</a> @rainer`;

test("Markdown mit HTML führt nichts aus: kein Script, kein Bild, kein Handler, nur sichere Links", async () => {
  const evil = comment(HULL.id, "c8", {
    version: 2,
    author: ANNA,
    body: EVIL,
    mentions: ["rainer"],
  });
  const { comments } = await open("/p/space-boys/a/hull", { comments: [evil] });
  const t = thread(await comments.findByText(/<script>window\.__pwned = 1<\/script>/));

  const region = screen.getByRole("region", { name: "Comments" });
  expect(region.querySelector("script, img, iframe, object, embed, style, form")).toBeNull();
  expect(region.querySelector("[onerror], [onclick], [onload]")).toBeNull();
  expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  // Das HTML steht als Text da, und die Überschrift gliedert die Seite nicht (nur der Titel des Assets ist eine h1).
  expect(t.getByText(/<img src="x" onerror="window\.__pwned = 2">/)).toBeTruthy();
  expect(t.getByText("Titel").tagName).toBe("P");
  expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  // Links: nur https mit rel/target; `javascript:` bleibt Text, ein Bild erscheint als Link ohne Laden.
  expect(t.queryByRole("link", { name: "a" })).toBeNull();
  const link = t.getByRole("link", { name: "b" });
  expect(link.getAttribute("href")).toBe("https://example.com/doku");
  expect(link.getAttribute("rel")).toBe("noopener noreferrer nofollow");
  expect(t.getByRole("link", { name: "Pixel" }).getAttribute("href")).toBe(
    "https://tracker.example/pixel.png",
  );
  expect(t.getByText("@rainer").className).toContain("mention");
});

test("Erwähnungen: nur die Handles, die der Server erkannt hat, sind hervorgehoben", async () => {
  const mixed = comment(HULL.id, "c9", {
    version: 2,
    author: ANNA,
    body: "@rainer und @niemand, `@rainer` im Code",
    mentions: ["rainer"],
  });
  const { comments } = await open("/p/space-boys/a/hull", { comments: [mixed] });
  const t = thread(await comments.findByText(/und @niemand/));
  const marked = [...document.querySelectorAll(".mention")].map((el) => el.textContent);
  expect(marked).toEqual(["@rainer"]);
  expect(t.getByText("@rainer", { selector: "code" })).toBeTruthy();
});

test("Kürzel c öffnet den Editor und tippt kein c hinein; ein zweites c holt den Fokus zurück", async () => {
  const { comments } = await open();
  await comments.findByText("Textur sieht gut aus.");

  expect(press(document.body, { key: "c" })).toBe(false);
  await waitFor(() => expect(document.activeElement).toBe(field()));
  expect(field().value).toBe("");
  // Der Fokus ist woanders (eine Schaltfläche): c bringt ihn zurück in den schon offenen Editor.
  comments.getAllByRole("button", { name: "Reply" })[0]?.focus();
  press(document.body, { key: "c" });
  expect(document.activeElement).toBe(field());
  expect(screen.getAllByRole("combobox", { name: "New comment" })).toHaveLength(1);
  // Esc im leeren Editor schließt ihn und gibt den Fokus zurück.
  press(field(), { key: "Escape" });
  expect(screen.queryByRole("combobox", { name: "New comment" })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(writeButton(comments)));
});

test("in Eingabefeldern, im Tag-Feld und in der Viewer-Bühne öffnet c nichts", async () => {
  const { page, comments } = await open();
  await comments.findByText("Textur sieht gut aus.");

  press(page.getByLabelText("Add tag"), { key: "c" });
  // Die Bühne des Bild-Viewers nimmt Tasten selbst an.
  press(await page.findByRole("application", { name: "Image view: Hull" }), { key: "c" });
  expect(screen.queryByRole("combobox", { name: "New comment" })).toBeNull();

  // Gegenprobe: Von der Seite aus öffnet c den Editor; in dessen Feld geschieht nichts mehr.
  press(document.body, { key: "c" });
  const draft = field();
  write("cc");
  press(draft, { key: "c" });
  expect(draft.value).toBe("cc");
  expect(screen.getAllByRole("combobox", { name: "New comment" })).toHaveLength(1);
});

test("? zeigt die Kürzel dieser Seite", async () => {
  const { page, comments } = await open();
  await comments.findByText("Textur sieht gut aus.");

  press(page.getByLabelText("Add tag"), { key: "?", shiftKey: true });
  expect(screen.queryByRole("dialog")).toBeNull();

  press(document.body, { key: "?", shiftKey: true });
  const dialog = within(await screen.findByRole("dialog", { name: "Keyboard shortcuts" }));
  expect(dialog.getByText("Write a comment")).toBeTruthy();
  expect(dialog.getByText("Show this overview")).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  // Der Hinweis im Panel erklärt, wie man dorthin kommt.
  expect(comments.getByText("Show keyboard shortcuts")).toBeTruthy();
});

test("auf Seiten ohne Kürzel tut ? nichts", async () => {
  server();
  renderApp("/");
  await screen.findByRole("heading", { name: "Start", level: 1 });
  press(document.body, { key: "?", shiftKey: true });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("scheitert das Laden der Kommentare, zeigt das Panel den Fehler, der Rest der Seite bleibt", async () => {
  const all = server({ failing: [`GET ${asset}`] });
  renderApp("/p/space-boys/a/hull");
  const page = await main();
  const comments = within(await page.findByRole("region", { name: "Comments" }));

  const alert = await comments.findByRole("alert");
  expect(alert.textContent).toContain("Internal server error");
  expect(page.getByRole("region", { name: "Versions" })).toBeTruthy();
  expect(page.getByRole("heading", { name: "Hull", level: 1 })).toBeTruthy();
  // Schreiben geht trotzdem; „Erneut versuchen“ fragt noch einmal.
  expect(writeButton(comments)).toBeTruthy();
  const before = calls(all, `GET ${asset}`).length;
  fireEvent.click(comments.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(calls(all, `GET ${asset}`).length).toBeGreaterThan(before));
}, 30_000);

test("viele Kommentare: das Panel holt alle Seiten, auch den Thread auf der letzten", async () => {
  const resolved = Array.from({ length: COMMENTS_MAX_PAGE_SIZE }, (_, i) =>
    comment(HULL.id, `r${i}`, { version: 2, state: "resolved", body: `Erledigt ${i}` }),
  );
  const last = comment(HULL.id, "last", { version: 2, body: "Ganz am Ende" });
  const { comments, calls: all } = await open("/p/space-boys/a/hull", {
    comments: [...resolved, last],
  });
  expect(await comments.findByText("Ganz am Ende")).toBeTruthy();
  expect(
    comments.getByRole("button", { name: `${COMMENTS_MAX_PAGE_SIZE} resolved threads` }),
  ).toBeTruthy();
  expect(calls(all, `GET ${asset}`).map((c) => c.query.get("cursor"))).toEqual([
    null,
    String(COMMENTS_MAX_PAGE_SIZE),
  ]);
});

/** Ändert Kommentare, als täte es jemand anderes: direkt beim Fake-Server, ohne die Oberfläche. */
async function elsewhere(method: string, path: string) {
  await fetch(new URL(`/api/v1${path}`, window.location.origin), {
    method,
    headers: { "Content-Type": "application/json" },
    body: method === "POST" ? "{}" : undefined,
  });
}

test("Entwurf einer Änderung übersteht Erledigen und Wiederöffnen des Threads", async () => {
  const { comments } = await open();
  const t = thread(await comments.findByText("Textur sieht gut aus."));
  fireEvent.click(t.getByRole("button", { name: "Edit" }));
  write("Textur sieht noch besser aus.", "Edit comment");

  // Erledigen verschiebt den Thread in die Liste „erledigt“: Der Entwurf geht mit, die Liste klappt dafür auf.
  fireEvent.click(t.getByRole("button", { name: "Resolve" }));
  await waitFor(() =>
    expect(comments.queryByRole("list", { name: "Open threads and status changes" })).toBeNull(),
  );
  expect(field("Edit comment").value).toBe("Textur sieht noch besser aus.");
  expect(
    comments.getByRole("button", { name: "2 resolved threads" }).getAttribute("aria-expanded"),
  ).toBe("true");
  // Den Fokus hatte „Erledigen“; er geht zum Editor-Knopf, nicht ins Leere.
  await waitFor(() => expect(document.activeElement).toBe(writeButton(comments)));

  fireEvent.click(thread(field("Edit comment")).getByRole("button", { name: "Reopen" }));
  await waitFor(() =>
    expect(comments.getByRole("list", { name: "Open threads and status changes" })).toBeTruthy(),
  );
  expect(field("Edit comment").value).toBe("Textur sieht noch besser aus.");
  // Speichern schließt den Editor und vergisst den Entwurf.
  fireEvent.click(thread(field("Edit comment")).getByRole("button", { name: "Save" }));
  expect(
    await comments.findByText("Textur sieht noch besser aus.", { selector: "p" }),
  ).toBeTruthy();
  expect(screen.queryByRole("combobox", { name: "Edit comment" })).toBeNull();
});

test("erledigt jemand anderes den Thread, bleiben die angefangene Antwort und ihr Fokus", async () => {
  const { comments, router } = await open();
  const t = thread(await comments.findByText("Textur sieht gut aus."));
  fireEvent.click(t.getByRole("button", { name: "Reply" }));
  write("Halb fertige Antwort", "Reply");
  await waitFor(() => expect(document.activeElement).toBe(field("Reply")));

  await elsewhere("POST", "/comments/c3/resolve");
  await refetchOnce(router.options.context.queryClient);

  // Der Thread steht jetzt unter „erledigt“; die Liste ist offen, weil er einen Entwurf hat.
  await waitFor(() =>
    expect(comments.queryByRole("list", { name: "Open threads and status changes" })).toBeNull(),
  );
  expect(thread(field("Reply")).getByText("Resolved by")).toBeTruthy();
  expect(field("Reply").value).toBe("Halb fertige Antwort");
  await waitFor(() => expect(document.activeElement).toBe(field("Reply")));
});

/** Der Umschalter der Liste „erledigt“ und ob sie offen ist. */
const resolvedToggle = (comments: ReturnType<typeof within>, count: number) =>
  comments.getByRole("button", { name: `${count} resolved threads` });

test("nach Erledigen mit offener Änderung und Speichern klappt der Umschalter die Liste wieder zu", async () => {
  const { comments } = await open();
  const t = thread(await comments.findByText("Textur sieht gut aus."));
  fireEvent.click(t.getByRole("button", { name: "Edit" }));
  write("Textur passt.", "Edit comment");
  fireEvent.click(t.getByRole("button", { name: "Resolve" }));
  await waitFor(() =>
    expect(resolvedToggle(comments, 2).getAttribute("aria-expanded")).toBe("true"),
  );

  fireEvent.click(thread(field("Edit comment")).getByRole("button", { name: "Save" }));
  expect(await comments.findByText("Textur passt.", { selector: "p" })).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("combobox", { name: "Edit comment" })).toBeNull());

  fireEvent.click(resolvedToggle(comments, 2));
  expect(resolvedToggle(comments, 2).getAttribute("aria-expanded")).toBe("false");
  expect(comments.queryByText("Textur passt.")).toBeNull();
  fireEvent.click(resolvedToggle(comments, 2));
  expect(await comments.findByText("Textur passt.", { selector: "p" })).toBeTruthy();
});

test("erledigt jemand anderes während einer Antwort: nach dem Abschicken klappt der Umschalter zu", async () => {
  const { comments, router } = await open();
  const t = thread(await comments.findByText("Textur sieht gut aus."));
  fireEvent.click(t.getByRole("button", { name: "Reply" }));
  write("Erledigt, danke", "Reply");
  await elsewhere("POST", "/comments/c3/resolve");
  await refetchOnce(router.options.context.queryClient);
  await waitFor(() =>
    expect(resolvedToggle(comments, 2).getAttribute("aria-expanded")).toBe("true"),
  );

  fireEvent.click(thread(field("Reply")).getByRole("button", { name: "Reply" }));
  expect(await comments.findByText("Erledigt, danke", { selector: "p" })).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("combobox", { name: "Reply" })).toBeNull());
  fireEvent.click(resolvedToggle(comments, 2));
  expect(resolvedToggle(comments, 2).getAttribute("aria-expanded")).toBe("false");
  expect(comments.queryByText("Erledigt, danke")).toBeNull();
});

test("die Liste „erledigt“ lässt sich auch mit offenem Editor zuklappen; der Entwurf bleibt", async () => {
  const { comments, router } = await open();
  const t = thread(await comments.findByText("Textur sieht gut aus."));
  fireEvent.click(t.getByRole("button", { name: "Reply" }));
  write("Noch nicht fertig", "Reply");
  await elsewhere("POST", "/comments/c3/resolve");
  await refetchOnce(router.options.context.queryClient);
  await waitFor(() =>
    expect(resolvedToggle(comments, 2).getAttribute("aria-expanded")).toBe("true"),
  );

  // Zuklappen bleibt zu, auch wenn die Liste danach neu lädt; Aufklappen zeigt den Entwurf wieder.
  fireEvent.click(resolvedToggle(comments, 2));
  expect(screen.queryByRole("combobox", { name: "Reply" })).toBeNull();
  await refetchOnce(router.options.context.queryClient);
  expect(resolvedToggle(comments, 2).getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(resolvedToggle(comments, 2));
  expect(field("Reply").value).toBe("Noch nicht fertig");
  // Abbrechen schließt den Editor; die Liste bleibt, wie die Person sie gestellt hat.
  fireEvent.click(thread(field("Reply")).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("combobox", { name: "Reply" })).toBeNull();
  fireEvent.click(resolvedToggle(comments, 2));
  expect(resolvedToggle(comments, 2).getAttribute("aria-expanded")).toBe("false");
});

test("ein Thread ohne Fokus nimmt ihn nach dem Umzug niemandem weg", async () => {
  const { comments, router } = await open();
  const t = thread(await comments.findByText("Textur sieht gut aus."));
  fireEvent.click(t.getByRole("button", { name: "Reply" }));
  write("Antwort für später", "Reply");
  // Jetzt schreibt die Person einen neuen Kommentar; die Antwort bleibt offen.
  fireEvent.click(writeButton(comments));
  write("Neuer Gedanke");
  await waitFor(() => expect(document.activeElement).toBe(field()));

  await elsewhere("POST", "/comments/c3/resolve");
  await refetchOnce(router.options.context.queryClient);
  await waitFor(() => expect(thread(field("Reply")).getByText("Resolved by")).toBeTruthy());
  expect(field("Reply").value).toBe("Antwort für später");
  expect(document.activeElement).toBe(field());
  expect(field().value).toBe("Neuer Gedanke");
});

test("gelöschte Threads: der neue Kommentar bleibt mit Fokus, auch nach eigenem Löschen", async () => {
  const { comments, router } = await open();
  await comments.findByText("Textur sieht gut aus.");
  fireEvent.click(writeButton(comments));
  write("Entwurf bleibt");

  // Jemand anderes löscht den Thread.
  await elsewhere("DELETE", "/comments/c3");
  await refetchOnce(router.options.context.queryClient);
  await waitFor(() => expect(comments.queryByText("Textur sieht gut aus.")).toBeNull());
  expect(field().value).toBe("Entwurf bleibt");
  expect(document.activeElement).toBe(field());

  // Ein eigener Thread wird gelöscht, während der neue Kommentar offen ist: Der Fokus geht in dessen Feld.
  fireEvent.click(comments.getByRole("checkbox", { name: "All versions" }));
  fireEvent.click(comments.getByRole("button", { name: "2 resolved threads" }));
  const t = thread(await comments.findByText("Logo fehlt"));
  fireEvent.click(t.getAllByRole("button", { name: "Delete" })[0] as HTMLElement);
  fireEvent.click(confirmDelete(t));
  await waitFor(() => expect(comments.queryByText("Logo fehlt")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(field()));
  expect(field().value).toBe("Entwurf bleibt");
});

test("neuer Kommentar zu einer älteren Version: er gehört zu der angezeigten", async () => {
  const { comments, calls: all } = await open("/p/space-boys/a/hull?v=1");
  await comments.findByText("zu dunkel");
  fireEvent.click(writeButton(comments));
  expect(comments.getByText(/Comment on version 1\./)).toBeTruthy();
  write("Auch hier");
  fireEvent.click(comments.getByRole("button", { name: "Comment" }));
  await comments.findByText("Auch hier", { selector: "p" });
  expect(calls(all, `POST ${asset}`).map((c) => c.body)).toEqual([
    { body: "Auch hier", version: 1 },
  ]);
});

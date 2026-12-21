// Guest links on the asset page (F-76, ADR 0019): button and panel per role, the dialog that shows the link once, with
// warnings and honest texts, the list with states, and revoking. The expectation per role is written out by hand here,
// not computed from `can`.
import { KisteApiError, type ShareLink } from "@quirkfish/kiste-api";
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

// Ship is a model. The real viewer lazy-loads three.js; loading often finishes only in the next test and blocks it for
// seconds (beyond the timeout under load). This file is about guest links, not the viewer.
vi.mock("@/components/asset-detail/viewers/model-viewer", () => ({
  default: () => <p>model viewer</p>,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "clipboard");
});

const HULL = hit("moonbase", "Hull", { currentVersion: 2 });
const SHIP = hit("moonbase", "Ship", { type: "model", currentVersion: 2 });
const SPACE = project("moonbase", { name: "Moonbase" });
const SELF = { id: ME.id, handle: ME.handle, name: ME.name, kind: "human" } as const;
const TOKEN = guestTokenOf(1);
const LINK = `https://kiste.example/s/${TOKEN}`;

const dialog = () => within(screen.getByRole("dialog"));
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
const count = (calls: Call[], route: string) => calls.filter((c) => c.route === route).length;
const options = (select: HTMLElement) =>
  [...(select as HTMLSelectElement).options].map((option) => option.textContent);
/**
 * Does the page's "…" menu have the "Guest link" item (ADR 0029)? Without a menu (the role allows no action) it does not.
 * The menu is closed again afterwards.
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
/** A click outside the dialog; Radix only listens for it after the first tick. */
async function clickOutside() {
  await new Promise((resolve) => setTimeout(resolve, 10));
  fireEvent.pointerDown(document.body);
  fireEvent.pointerUp(document.body);
  fireEvent.click(document.body);
  await new Promise((resolve) => setTimeout(resolve, 20));
}

/** The query client caches as text: keys and data of the queries, keys and state of the mutations. */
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

/** Opens the asset page of Hull (versions 1 and 2, `hull.png`); without `me`, as global admin. */
async function open(state: Partial<FakeState> = {}, path = "/p/moonbase/a/hull") {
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
  await roleLoaded("Moonbase");
  return { calls, router, state: fake, page };
}

async function openDialog() {
  await chooseAssetAction("Guest link");
  await screen.findByRole("dialog", { name: "Create guest link" });
  // The versions come from the page cache; the form is ready after that.
  return dialog().findByRole("combobox", { name: "Version" });
}

async function createLink() {
  await openDialog();
  fireEvent.click(dialog().getByRole("button", { name: "Create link" }));
  return screen.findByRole("dialog", { name: "Guest link created" });
}

const withRole = (role: "viewer" | "commenter" | "editor" | "project_admin") => ({
  me: { isAdmin: false },
  projects: [project("moonbase", { name: "Moonbase", role })],
});

test.each([
  ["viewer", false],
  ["commenter", false],
  ["editor", true],
  ["project_admin", true],
] as const)("role %s: button and panel visible = %s", async (role, visible) => {
  const { calls } = await open(withRole(role));
  if (visible) {
    expect(await guestButton()).toBe(true);
    expect(await screen.findByRole("region", { name: "Guest links" })).toBeTruthy();
  } else {
    // The role is known (sidebar loaded): what is missing now is missing because of the role.
    expect(await guestButton()).toBe(false);
    expect(guestPanel()).toBeNull();
    expect(count(calls, `GET /assets/${HULL.id}/share-links`)).toBe(0);
  }
});

test("global admin (only viewer in the project): button and panel", async () => {
  await open({ projects: [project("moonbase", { name: "Moonbase", role: "viewer" })] });
  expect(await guestButton()).toBe(true);
  expect(await screen.findByRole("region", { name: "Guest links" })).toBeTruthy();
});

test("archived asset: no button, the panel stays (view and revoke)", async () => {
  await open({
    assets: [{ ...HULL, archivedAt: "2026-01-02T00:00:00.000Z" }],
    guestLinks: { [HULL.id]: [shareLink("sl1", { label: "Client" })] },
  });
  const panel = within(await screen.findByRole("region", { name: "Guest links" }));
  expect(await panel.findByText("Client")).toBeTruthy();
  expect(panel.getByRole("button", { name: /Revoke guest link/ })).toBeTruthy();
  expect(await guestButton()).toBe(false);
});

test("without a displayed version (unknown number): no button, the panel stays", async () => {
  await open({}, "/p/moonbase/a/hull?v=9");
  await screen.findByText("Version 9 does not exist");
  expect(await screen.findByRole("region", { name: "Guest links" })).toBeTruthy();
  expect(await guestButton()).toBe(false);
});

test("candidate set: neither button nor panel", async () => {
  const set = hit("moonbase", "Anchor Run", { id: "set1", kind: "candidate_set" });
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets: [set], versions: {} });
  renderApp("/p/moonbase/sets/anchor-run");
  await screen.findByRole("heading", { name: "Anchor Run", level: 1 });
  await roleLoaded("Moonbase");
  expect(await guestButton()).toBe(false);
  expect(guestPanel()).toBeNull();
  expect(calls.some((c) => c.route.endsWith("/share-links"))).toBe(false);
});

test("form: version preset to the displayed one and selectable, expiry 7 days out of exactly 1/7/30/90, label empty; the body has all four fields", async () => {
  const { calls } = await open({}, "/p/moonbase/a/hull?v=1");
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
  type("Label", "  For client X ");
  fireEvent.click(dialog().getByRole("button", { name: "Create link" }));
  await screen.findByRole("dialog", { name: "Guest link created" });
  expect(calls.find((c) => c.route === "POST /share-links")?.body).toEqual({
    assetId: HULL.id,
    version: 2,
    expiresInDays: 30,
    label: "For client X",
  });
});

test("defaults unchanged: body with the displayed version, 7 days and an empty label", async () => {
  const { calls } = await open();
  await createLink();
  expect(calls.find((c) => c.route === "POST /share-links")?.body).toEqual({
    assetId: HULL.id,
    version: 2,
    expiresInDays: 7,
    label: "",
  });
});

test('shown once: link with copy, in no cache; clicking outside does not close; after "Done" it is gone everywhere and a new dialog shows the form', async () => {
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
  // The list reloads and shows the link, without token.
  const panel = within(screen.getByRole("region", { name: "Guest links" }));
  expect(await panel.findByText("No label")).toBeTruthy();
  expect(state.guestLinks?.[HULL.id]).toHaveLength(1);
  expect(document.body.textContent).not.toContain(TOKEN);

  await openDialog();
  expect(dialog().getByRole("button", { name: "Create link" })).toBeTruthy();
  expect(document.body.textContent).not.toContain(TOKEN);
});

test("request pending: button disabled, Esc, clicking outside and Cancel do not close; then the link appears (one request)", async () => {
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
  // Once the link is shown, Esc closes (as with tokens), clicking outside does not (checked above).
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await closed();
  expect(document.body.textContent).not.toContain(TOKEN);
});

test("warnings before creating follow the page address (here http://localhost), afterwards the returned link", async () => {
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
])("warnings after creating for %s", async (publicUrl, expected) => {
  await open({ publicUrl });
  await createLink();
  const notes = dialog().queryAllByRole("note");
  expect(notes).toHaveLength(expected.length);
  expected.forEach((text, i) => {
    expect(notes[i]?.textContent).toMatch(text);
  });
});

test("honest note: file name and download of the main file; for .gltf also all files of the version; no copy protection promised", async () => {
  await open({}, "/p/moonbase/a/ship?v=1");
  const versionSelect = await openDialog();
  const exposure = () => dialog().getByText(/^View only is not copy protection/).textContent ?? "";
  expect(exposure()).toMatch(/see the file name and can download the main file\.$/);
  expect(exposure()).not.toMatch(/files of this version/);

  fireEvent.change(versionSelect, { target: { value: "2" } });
  expect(exposure()).toMatch(/download the main file and the files of this version that it loads/);
  expect(exposure()).toMatch(/even one the glTF doesn't reference/);

  // Nothing in the dialog promises that something cannot be copied or downloaded.
  const text = screen.getByRole("dialog").textContent ?? "";
  expect(text).not.toMatch(
    /can(no|')t (be )?(copied|downloaded)|protected|prevents? (copying|download)/i,
  );
});

const LIST: ShareLink[] = [
  shareLink("sl5", { label: "Client X", version: 2, lastAccessedAt: "2025-12-31T23:00:00.000Z" }),
  shareLink("sl4", { label: "", version: 1 }),
  shareLink("sl3", {
    label: "Old review",
    state: "revoked",
    revokedAt: "2026-01-02T00:00:00.000Z",
    revokedBy: { id: "u-ben", handle: "ben", name: "Ben Rot", kind: "human" },
  }),
  shareLink("sl2", {
    label: "On deactivation",
    state: "revoked",
    revokedAt: "2026-01-02T00:00:00.000Z",
    revokedBy: null,
  }),
  shareLink("sl1", { label: "Old link", state: "expired" }),
  shareLink("sl0", { label: "Dormant", state: "suspended", createdBy: SELF }),
];

test("list: label, version, state, creator, created, expiry, last opened; order of the response; revocation with or without a person; reason when suspended", async () => {
  await open({ guestLinks: { [HULL.id]: structuredClone(LIST) } });
  const list = within(await screen.findByRole("list", { name: "Guest links" }));
  const item = (title: string) =>
    within(list.getByRole("heading", { name: title, level: 3 }).closest("li") as HTMLElement);

  expect(list.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
    "Client X",
    "No label",
    "Old review",
    "On deactivation",
    "Old link",
    "Dormant",
  ]);
  const client = item("Client X");
  expect(client.getByText("Version 2")).toBeTruthy();
  expect(client.getByText("Active")).toBeTruthy();
  expect(client.getByText("Created by")).toBeTruthy();
  expect(client.getByText(LINK_CREATOR.name)).toBeTruthy();
  expect(client.getByText("Created")).toBeTruthy();
  expect(client.getByText("Valid until")).toBeTruthy();
  expect(client.getByText("Last opened")).toBeTruthy();
  expect(client.queryByText("never opened")).toBeNull();
  expect(item("No label").getByText("Version 1")).toBeTruthy();
  expect(item("No label").getByText("never opened")).toBeTruthy();
  expect(item("Old review").getByText("Revoked")).toBeTruthy();
  expect(item("Old review").getByText(/^revoked by Ben Rot/)).toBeTruthy();
  expect(item("On deactivation").getByText(/^revoked\b/)).toBeTruthy();
  expect(item("On deactivation").queryByText(/revoked by/)).toBeNull();
  expect(item("Old link").getByText("Expired")).toBeTruthy();
  expect(item("Old link").getByText("Expired on")).toBeTruthy();
  expect(item("Dormant").getByText("Suspended")).toBeTruthy();
  expect(
    item("Dormant").getByText(/delivers nothing right now: its creator lost the editor role/),
  ).toBeTruthy();
  for (const title of ["Old review", "On deactivation", "Old link"]) {
    expect(item(title).queryByRole("button", { name: /Revoke/ })).toBeNull();
  }
  // Admin: active and suspended links can be revoked; the buttons have distinct names.
  const names = list
    .getAllByRole("button", { name: /Revoke guest link/ })
    .map((button) => button.getAttribute("aria-label"));
  expect(names).toHaveLength(3);
  expect(new Set(names).size).toBe(3);
  expect(names[0]).toBe("Revoke guest link “Client X” (version 2)");
  expect(names[1]).toMatch(/^Revoke guest link for version 1 from /);
});

test('empty list: "No guest link yet"', async () => {
  await open();
  const panel = within(await screen.findByRole("region", { name: "Guest links" }));
  expect(await panel.findByText("No guest link yet")).toBeTruthy();
});

test("list fails: error display with Try again", async () => {
  await open({ failing: [`GET /assets/${HULL.id}/share-links`] });
  const panel = within(await screen.findByRole("region", { name: "Guest links" }));
  expect(await panel.findByRole("alert", {}, { timeout: 5000 })).toBeTruthy();
  expect(panel.getByRole("button", { name: "Try again" })).toBeTruthy();
});

test("editor: revokes only own links; project admin also others'", async () => {
  const links = [
    shareLink("sl2", { label: "Mine", createdBy: SELF }),
    shareLink("sl1", { label: "From Anna" }),
  ];
  await open({ ...withRole("editor"), guestLinks: { [HULL.id]: structuredClone(links) } });
  const list = within(await screen.findByRole("list", { name: "Guest links" }));
  expect(list.getByRole("button", { name: "Revoke guest link “Mine” (version 1)" })).toBeTruthy();
  expect(
    list.queryByRole("button", { name: "Revoke guest link “From Anna” (version 1)" }),
  ).toBeNull();
  cleanup();

  await open({ ...withRole("project_admin"), guestLinks: { [HULL.id]: structuredClone(links) } });
  const admin = within(await screen.findByRole("list", { name: "Guest links" }));
  expect(
    admin.getByRole("button", { name: "Revoke guest link “From Anna” (version 1)" }),
  ).toBeTruthy();
});

test("revoke: confirmation, Cancel changes nothing; then revoked by me, focus on the card", async () => {
  const { calls, state } = await open({
    guestLinks: { [HULL.id]: [shareLink("sl1", { label: "Client X" })] },
  });
  const button = await screen.findByRole("button", {
    name: "Revoke guest link “Client X” (version 1)",
  });
  fireEvent.click(button);
  await screen.findByRole("dialog", { name: "Revoke guest link “Client X”?" });
  expect(
    dialog().getByText(
      "The link stops working immediately. What a guest has already loaded can't be taken back.",
    ),
  ).toBeTruthy();
  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  await closed();
  expect(count(calls, "POST /share-links/sl1/revoke")).toBe(0);

  fireEvent.click(screen.getByRole("button", { name: "Revoke guest link “Client X” (version 1)" }));
  await screen.findByRole("dialog", { name: "Revoke guest link “Client X”?" });
  fireEvent.click(dialog().getByRole("button", { name: "Revoke guest link" }));
  await closed();
  expect(count(calls, "POST /share-links/sl1/revoke")).toBe(1);
  expect(state.guestLinks?.[HULL.id]?.[0]?.state).toBe("revoked");
  const card = screen
    .getByRole("heading", { name: "Client X", level: 3 })
    .closest("li") as HTMLElement;
  await waitFor(() => expect(within(card).getByText("Revoked")).toBeTruthy());
  expect(within(card).getByText(new RegExp(`^revoked by ${ME.name}`))).toBeTruthy();
  expect(within(card).queryByRole("button", { name: /Revoke/ })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(card));
});

test("revoke fails with 403: the text stays in the dialog, not the CSRF text", async () => {
  await open({
    guestLinks: { [HULL.id]: [shareLink("sl1", { label: "Client X" })] },
    denied: { "POST /share-links/sl1/revoke": "insufficient_role" },
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "Revoke guest link “Client X” (version 1)" }),
  );
  await screen.findByRole("dialog", { name: "Revoke guest link “Client X”?" });
  fireEvent.click(dialog().getByRole("button", { name: "Revoke guest link" }));
  expect((await dialog().findByRole("alert")).textContent).toMatch(
    /^Your role in this project doesn't allow this: guest links need at least the editor role/,
  );
  expect(screen.getByRole("dialog", { name: "Revoke guest link “Client X”?" })).toBeTruthy();
});

test("revoking a link that no longer exists: 404 with its own text", async () => {
  const { state } = await open({
    guestLinks: { [HULL.id]: [shareLink("sl1", { label: "Client X" })] },
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "Revoke guest link “Client X” (version 1)" }),
  );
  await screen.findByRole("dialog", { name: "Revoke guest link “Client X”?" });
  // Meanwhile the link is gone (say, moved with the asset into a project without a role).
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
])("creating fails with %s: understandable text in the form", async (_, state, expected) => {
  await open(state);
  await openDialog();
  fireEvent.click(dialog().getByRole("button", { name: "Create link" }));
  expect((await dialog().findByRole("alert")).textContent).toMatch(expected);
  expect(screen.getByRole("dialog", { name: "Create guest link" })).toBeTruthy();
  expect(document.body.textContent).not.toContain("/s/");
});

test("error texts: a text of its own per code in de and en, never the CSRF text and never the unknown error", async () => {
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

test("offline: creating fails at once with the network message instead of pausing; nothing goes out later", async () => {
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

test("offline: revoking fails at once with the network message; nothing is retried after Cancel", async () => {
  const { calls } = await open({
    guestLinks: { [HULL.id]: [shareLink("sl1", { label: "Client X" })] },
    offline: ["POST /share-links/sl1/revoke"],
  });
  const button = await screen.findByRole("button", {
    name: "Revoke guest link “Client X” (version 1)",
  });
  try {
    onlineManager.setOnline(false);
    fireEvent.click(button);
    await screen.findByRole("dialog", { name: "Revoke guest link “Client X”?" });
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

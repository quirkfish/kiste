import type { RenditionList } from "@quirkfish/kiste-api";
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
/** What the browser delivers on a drop (jsdom has no DataTransfer): files as entries, folders recognisable. */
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

test("dropping files on the project page: one asset per file, name without extension, the grid refreshes", async () => {
  // The background jobs are still running: the grid must refresh from the upload itself before that.
  const pending: RenditionList = { status: "pending", items: [] };
  const { calls, page } = await projectPage({
    loggedIn: true,
    renditions: { "a-moon-base-hull-final/1": pending, "a-moon-base-anker/1": pending },
  });

  // While dragging, the page shows where the files go.
  fireEvent.dragEnter(document.body, { dataTransfer: transfer(file("a.png")) });
  expect(screen.getByText("Drop files to add them to “Moon Base”")).toBeTruthy();
  drop(file("Hull.final.png"), file("Anker.glb", "x", "model/gltf-binary"));
  expect(screen.queryByText("Drop files to add them to “Moon Base”")).toBeNull();

  await within(bar()).findByText("2 files uploaded");
  const created = calls.filter((c) => c.route === "POST /assets");
  expect(created.map((c) => c.body?.name)).toEqual(["Hull.final", "Anker"]);
  expect(created.map((c) => c.body?.project)).toEqual(["moon-base", "moon-base"]);
  // The list reloads after the upload: both assets are in the grid.
  await waitFor(() => expect(castNames()).toEqual(expect.arrayContaining(["Hull.final", "Anker"])));
  expect(page.queryByText("No assets in this project yet")).toBeNull();
  // Finished rows link to the asset.
  const link = within(bar()).getByRole("link", { name: "Open Anker.glb" });
  expect(link.getAttribute("href")).toBe("/p/moon-base/a/anker");
});

test("the same file dropped twice: one upload, one asset", async () => {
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

test("picking files via the button", async () => {
  const { calls, page } = await projectPage();
  const picker = document.querySelector<HTMLInputElement>("input[type=file]");
  expect(picker?.multiple).toBe(true);
  expect(page.getByRole("button", { name: "Upload files" })).toBeTruthy();

  fireEvent.change(picker as HTMLInputElement, { target: { files: [file("Hull.png")] } });

  await within(bar()).findByText("1 file uploaded");
  expect(calls.find((c) => c.route === "POST /assets")?.body?.name).toBe("Hull");
});

test("ten images at once: never more than three at a time, ten assets at the end", async () => {
  const blocked = gate();
  const { calls } = await projectPage({ loggedIn: true, uploadsBlocked: blocked.promise });

  drop(...Array.from({ length: 10 }, (_, i) => file(`bild-${i}.png`, `inhalt ${i}`)));

  await waitFor(() => expect(routes(calls).filter((r) => r === "PUT /blobs")).toHaveLength(3));
  expect(within(bar()).getByText("Uploading 0 of 10 …")).toBeTruthy();
  expect(within(bar()).getAllByText("Waiting …")).toHaveLength(7);
  // While the first three hang, no fourth one starts.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(routes(calls).filter((r) => r === "PUT /blobs")).toHaveLength(3);

  blocked.release();
  await within(bar()).findByText("10 files uploaded");
  expect(routes(calls).filter((r) => r === "POST /assets")).toHaveLength(10);
  await waitFor(() => expect(castNames()).toHaveLength(10));
});

test("progress per file, cancel removes it from the bar and stops the request", async () => {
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
  // Only b.png was created; a.png was cancelled and no longer shows up.
  expect(calls.filter((c) => c.route === "POST /assets").map((c) => c.body?.name)).toEqual(["b"]);
  expect(within(bar()).queryByText("a.png")).toBeNull();
});

test("an error shows the message and 'Try again' uploads the file again", async () => {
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

test("a dropped connection shows a clear message after the retries", async () => {
  await projectPage();
  const served = globalThis.fetch;
  let puts = 0;
  // Every PUT fails as with a dropped connection; counted to check the retries.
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
  // Six retries with growing delays (1 s to 30 s, 61 s in total), then the message.
  await vi.advanceTimersByTimeAsync(61_000);
  expect((await within(bar()).findByRole("alert")).textContent).toContain(
    "The connection was interrupted",
  );
  expect(puts).toBe(7);
}, 15_000); // seven requests plus rendering between the delays; slow CI runners need the time

test("back online: uploads that failed on the connection resume by themselves, others do not", async () => {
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
  // a.png fails on the server (500, stays failed), b.png on the connection.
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
}, 15_000); // two uploads, one of them with all retries; slow CI runners need the time

test("large file: progress per chunk, after an error 'Try again' resumes at the same offset", async () => {
  const { calls } = await projectPage();
  const served = globalThis.fetch;
  let patches = 0;
  // The second chunk fails once.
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
  // The first chunk (4 MB of 9 MB) had already arrived.
  const progress = within(bar()).getByRole("progressbar", { name: "Upload progress of big.bin" });
  expect(progress.getAttribute("aria-valuenow")).toBe("44");
  fireEvent.click(within(bar()).getByRole("button", { name: "Try again: big.bin" }));
  await within(bar()).findByText("1 file uploaded");

  const sent = calls
    .filter((c) => c.route.startsWith("PATCH"))
    .map((c) => c.headers.get("upload-offset"));
  // The failed chunk from 4 MB did not reach the server; after 'Try again' it continues there,
  // not at 0: a single upload, no byte twice.
  expect(sent).toEqual(["0", String(4 * MB), String(8 * MB)]);
  expect(routes(calls).filter((r) => r === "POST /uploads")).toHaveLength(1);
  expect(routes(calls)).toContain("HEAD /uploads/u1");
  expect(routes(calls).filter((r) => r === "POST /assets")).toHaveLength(1);
});

test("the page warns on leaving while uploads are running", async () => {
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

test("folders are skipped, the files next to them are uploaded", async () => {
  const { calls, page } = await projectPage();

  drop("folder", file("a.png"));

  expect((await page.findByRole("alert")).textContent).toContain("Folders can't be uploaded yet");
  await within(bar()).findByText("1 file uploaded");
  expect(routes(calls).filter((r) => r === "POST /assets")).toHaveLength(1);

  fireEvent.click(page.getByRole("button", { name: "Dismiss message" }));
  expect(page.queryByRole("alert")).toBeNull();
});

test("dragging items that do not come from the file system (text, links) does not trigger anything", async () => {
  const { calls } = await projectPage();
  const dataTransfer = { types: ["text/plain"], items: [] };
  fireEvent.dragEnter(document.body, { dataTransfer });
  fireEvent.drop(document.body, { dataTransfer });
  expect(screen.queryByRole("region", { name: "Uploads" })).toBeNull();
  expect(routes(calls)).not.toContain("PUT /blobs");
});

test("after the upload the page waits for the new version's background jobs", async () => {
  const { calls } = await projectPage();
  drop(file("Hull.png"));
  await within(bar()).findByText("1 file uploaded");
  await waitFor(() =>
    expect(routes(calls)).toContain("GET /assets/a-moon-base-hull/versions/1/renditions"),
  );
});

// Detail page: new version

const V1 = version(HULL.id, 1, { note: "erste", createdAt: "2026-01-01T10:00:00.000Z" });
const V2 = version(HULL.id, 2, { note: "second", createdAt: "2026-01-02T10:00:00.000Z" });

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

test("dropping a file on the detail page: after the note a new version, the page shows it", async () => {
  // The new version's jobs are still running: the page must refresh from the upload itself.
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
    target: { value: "  with texture  " },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Upload" }));
  expect(screen.queryByRole("dialog")).toBeNull();

  await within(bar()).findByText("Version 3 created");
  const post = calls.find((c) => c.route === `POST /assets/${HULL.id}/versions`);
  expect(post?.body).toMatchObject({
    note: "with texture",
    files: [{ path: "hull-v3.png", role: "main" }],
  });
  expect(within(bar()).getByText("New version of Hull")).toBeTruthy();
  // The detail page reloads: version 3 is there and shown as the current one.
  await page.findByText("Showing version 3 (current)");
  const versions = within(page.getByRole("region", { name: "Versions" }));
  expect(versions.getAllByRole("listitem")).toHaveLength(3);
  expect(versions.getByText("with texture")).toBeTruthy();
  expect(routes(calls)).not.toContain("POST /assets");
});

test("the 'Upload new version' button picks exactly one file; without a note it stays empty", async () => {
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

test("several files on the detail page: notice, no dialog, no upload", async () => {
  const { calls, page } = await detailPage();

  drop(file("a.png"), file("b.png"));

  expect((await page.findByRole("alert")).textContent).toContain("Please drop a single file");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("region", { name: "Uploads" })).toBeNull();
  expect(routes(calls)).not.toContain("PUT /blobs");
});

test("Cancel in the dialog uploads nothing", async () => {
  const { calls } = await detailPage();
  drop(file("a.png"));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(routes(calls)).not.toContain("PUT /blobs");
});

test("uploads keep running when switching between pages", async () => {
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

  drop(file("new.png"));
  await within(bar()).findByRole("progressbar");
  fireEvent.click(page.getByRole("link", { name: "Hull" }));
  await screen.findByRole("heading", { name: "Hull", level: 1 });
  expect(within(bar()).getByRole("progressbar")).toBeTruthy();

  blocked.release();
  await within(bar()).findByText("1 file uploaded");
  expect(routes(calls)).toContain("POST /assets");
  expect(router.state.location.pathname).toBe("/p/moon-base/a/hull");
});

/** Opens the user menu and chooses 'Sign out'. */
async function chooseSignOut() {
  fireEvent.keyDown(screen.getByRole("button", { name: "User menu" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Sign out" }));
}

test("signing out with a running upload asks first; 'Stay signed in' and Esc keep the upload running", async () => {
  const blocked = gate();
  const { calls } = await projectPage({ loggedIn: true, uploadsBlocked: blocked.promise });
  drop(file("a.png"));
  await within(bar()).findByRole("progressbar");

  await chooseSignOut();
  const dialog = await screen.findByRole("dialog", { name: "Sign out?" });
  expect(
    within(dialog).getByText("Uploads are still running. Signing out cancels them."),
  ).toBeTruthy();
  // The confirmation stands alone; nothing is signed out yet.
  expect(routes(calls)).not.toContain("POST /auth/logout");

  // Esc and 'Stay signed in' close the confirmation without changing anything; focus returns to the user menu.
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await chooseSignOut();
  fireEvent.click(await screen.findByRole("button", { name: "Stay signed in" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "User menu" })),
  );
  expect(routes(calls)).not.toContain("POST /auth/logout");
  expect(within(bar()).getByRole("progressbar")).toBeTruthy(); // the upload is still running

  // The upload keeps running and finishes; the page stays, the user stays signed in.
  blocked.release();
  await within(bar()).findByText("1 file uploaded");
  expect(routes(calls)).toContain("POST /assets");
  expect(routes(calls)).not.toContain("POST /auth/logout");
  expect(screen.getByRole("heading", { name: "Moon Base", level: 1 })).toBeTruthy();
});

test("signing out with a running upload: confirming cancels the upload and signs out", async () => {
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
  // The cancelled upload never reaches the server, even if its response were released now.
  blocked.release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(routes(calls)).not.toContain("POST /assets");
});

const MB = 1024 * 1024;
/** Above the limit for direct uploads (8 MB): goes resumable via tus, with its URL in localStorage. */
const bigFile = (name = "big.bin") =>
  new File([new Uint8Array(9 * MB)], name, { type: "application/octet-stream", lastModified: 1 });
const resumeKeys = () => Object.keys(localStorage).filter((key) => key.includes(".upload."));

test("signing out with a running tus upload: first the server discards it, then sign-out happens; no resume key remains", async () => {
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
  // The user's keys are gone; another user's and 'Recently viewed' remain.
  expect(resumeKeys()).toEqual(["kiste.user.u2.upload.fremd"]);
  expect(localStorage.getItem("kiste.user.u1.recent")).toBe("[]");
});

/** A project page with a tus upload whose second chunk fails with 500: it is in state `error`. */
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

test("discarding a failed tus upload (✕): discarded on the server and in localStorage", async () => {
  const calls = await failedBigUpload();
  fireEvent.click(within(bar()).getByRole("button", { name: "Dismiss big.bin" }));
  await waitFor(() => expect(routes(calls)).toContain("DELETE /uploads/u1"));
  expect(resumeKeys()).toEqual([]);
  expect(screen.queryByRole("region", { name: "Uploads" })).toBeNull();
});

test("signing out with a failed tus upload: no confirmation, but discarded first, then signed out", async () => {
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
    "server unreachable",
    "offline" as const,
    "No connection to the server. Check your connection and try again.",
  ],
  ["server answers with 500", "failing" as const, "Internal server error"],
])(
  "sign-out fails (%s): message in the dialog, the user stays signed in; the uploads are already cancelled; 'Try again' signs out",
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
    // Signed in, on the same page (behind the dialog); the upload is cancelled and never arrives.
    const hidden = { hidden: true };
    expect(router.state.location.pathname).toBe("/p/moon-base");
    expect(screen.getByRole("heading", { name: "Moon Base", level: 1, ...hidden })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Sign in", ...hidden })).toBeNull();
    expect(screen.queryByRole("region", { name: "Uploads", ...hidden })).toBeNull();
    blocked.release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(routes(calls)).not.toContain("POST /assets");

    // 'Close' only closes; focus returns to the user menu.
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "User menu" })),
    );

    // Once more: the message again (the uploads are still named in it); once the server is back, 'Try again' signs out.
    await chooseSignOut();
    const again = await screen.findByRole("dialog", { name: "Sign-out failed" });
    expect(within(again).getByRole("alert").textContent).toBe(reason);
    state[broken] = [];
    fireEvent.click(within(again).getByRole("button", { name: "Try again" }));
    await screen.findByRole("heading", { name: "Sign in" });
    expect(routes(calls).filter((r) => r === "POST /auth/logout")).toHaveLength(3);
  },
);

test("signing out without a running upload does not ask, not even with finished ones in the bar", async () => {
  const { calls } = await projectPage();
  drop(file("a.png"));
  await within(bar()).findByText("1 file uploaded");

  await chooseSignOut();
  await screen.findByRole("heading", { name: "Sign in" });
  expect(routes(calls)).toContain("POST /auth/logout");
});

import type { Asset, AssetRun, RenditionList, Version } from "@quirkfish/kiste-api";
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { ASSETS_KEY, assetQuery, renditionsQuery } from "./api";
import { useAssetUpdate } from "./components/asset-detail/use-asset-update";
import {
  assetMenu,
  type Call,
  castEntry,
  chooseAssetAction,
  type FakeState,
  fakeServer,
  hit,
  project,
  refetchOnce,
  renderApp,
  type,
  usageRow,
  version,
} from "./test-utils";

const SPACE = project("starfield", { name: "Starfield" });
const MOON = project("moon-base", { name: "Moon Base" });
const OLD = project("old-stuff", { name: "Old Stuff", archivedAt: "2026-01-02T00:00:00.000Z" });

const THUMB_1 = "1".repeat(64);
const THUMB_2 = "2".repeat(64);
const HULL = hit("starfield", "Hull", {
  description: "Main hull",
  tags: ["ship"],
  status: "approved",
  currentVersion: 2,
  thumbnailSha256: THUMB_2,
});
// Another asset with tags: source of the tag suggestions.
const ANCHOR = hit("starfield", "Anchor", { tags: ["style/lowpoly", "ship", "style"] });
const ALEX = { id: "u1", handle: "alex", name: "Alex", kind: "human" } as const;
const COMFY = { id: "u2", handle: "comfy-bot", name: "ComfyUI Bot", kind: "agent" } as const;

const PROMPT = "lowpoly spaceship hull, orange paint";
const V1 = version(HULL.id, 1, {
  note: "first sketch",
  creator: ALEX,
  createdBy: ALEX.id,
  createdAt: "2026-01-01T10:00:00.000Z",
  files: [
    { path: "hull.png", sha256: "a".repeat(64), role: "main", size: 2048, mime: "image/png" },
  ],
  metadata: { auto: { image: { width: 512, height: 512, format: "png", hasAlpha: false } } },
});
const V2 = version(HULL.id, 2, {
  note: "with texture",
  status: "approved",
  creator: COMFY,
  createdBy: COMFY.id,
  createdAt: "2026-01-02T10:00:00.000Z",
  files: [
    {
      path: "hull-v2.png",
      sha256: "b".repeat(64),
      role: "main",
      size: 3 * 1024 * 1024,
      mime: "image/png",
    },
    {
      path: "textures/paint 1.png",
      sha256: "c".repeat(64),
      role: "extra",
      size: 100,
      mime: "image/png",
    },
  ],
  metadata: {
    style: "lowpoly",
    auto: {
      image: { width: 1024, height: 768, format: "png", hasAlpha: false },
      generator: { tool: "comfyui", prompt: PROMPT, negativePrompt: "blurry", seed: 42, steps: 20 },
    },
  },
  provenance: { tool: "comfyui", sources: ["starfield/sketch@1"] },
});
const rendition = (sha256: string): RenditionList => ({
  status: "done",
  items: [{ kind: "thumb-256", sha256, source: "generated", size: 900, mime: "image/webp" }],
});
const RENDITIONS = { [`${HULL.id}/1`]: rendition(THUMB_1), [`${HULL.id}/2`]: rendition(THUMB_2) };

const server = (versions: Version[] = [V1, V2], extra: Partial<FakeState> = {}) =>
  fakeServer({
    loggedIn: true,
    projects: [SPACE, MOON, OLD],
    assets: [HULL, ANCHOR],
    versions: { [HULL.id]: versions },
    renditions: RENDITIONS,
    // The project page is the cast (ADR 0025): Hull is a row there.
    cast: { starfield: { items: [castEntry("starfield", "Hull")] } },
    ...extra,
  });

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "clipboard");
});

const main = async () => within(await screen.findByRole("main"));
/** The page has loaded once the header and the version list are there. */
async function detail(path = "/p/starfield/a/hull") {
  const router = renderApp(path);
  const page = await main();
  await page.findByRole("heading", { name: "Hull", level: 1 });
  await page.findByRole("region", { name: "Versions" });
  return { router, page };
}
const panel = (page: ReturnType<typeof within>, name: string) =>
  within(page.getByRole("region", { name }));
const routes = (calls: Call[]) => calls.map((c) => c.route);
const calledWith = (calls: Call[], route: string) => calls.find((c) => c.route === route);

// The first test of the file loads the route chunks cold; on a slow runner (all files in parallel) that takes several
// seconds. Hence a generous timeout; the default 5 s stay for all the others.
test("detail page shows header, versions (newest first, human/agent recognizable) and files", async () => {
  const calls = server();
  const { page } = await detail();

  // Header: project, description, type, status of the shown (current) version, tags.
  expect(page.getByRole("link", { name: "Starfield" }).getAttribute("href")).toBe("/p/starfield");
  expect(page.getByText("Main hull")).toBeTruthy();
  // Type with dimensions as a tag in the header.
  expect(page.getByText(/^Image · 1,024 × 768 px/)).toBeTruthy();
  expect(page.getByText("Showing version 2 (current)")).toBeTruthy();
  expect(page.getByRole("list", { name: "Tags" }).textContent).toBe("ship");

  // Version list: newest first, the shown one is marked; creator with kind, date, note, status.
  const versions = panel(page, "Versions");
  const items = versions.getAllByRole("listitem");
  expect(items.map((li) => li.textContent)).toEqual([
    expect.stringContaining("Version 2"),
    expect.stringContaining("Version 1"),
  ]);
  const [second, first] = items.map((li) => within(li)) as [
    ReturnType<typeof within>,
    ReturnType<typeof within>,
  ];
  expect(second.getByText("Current")).toBeTruthy();
  expect(second.getByText("Approved")).toBeTruthy();
  expect(second.getByText("ComfyUI Bot")).toBeTruthy();
  expect(second.getByText("(agent)")).toBeTruthy();
  expect(second.getByText("with texture")).toBeTruthy();
  expect(second.getByRole("link", { name: "Version 2" }).getAttribute("aria-current")).toBeTruthy();
  expect(first.getByText("Alex")).toBeTruthy();
  expect(first.getByText("(person)")).toBeTruthy();
  expect(first.getByText("Draft")).toBeTruthy();
  expect(first.queryByText("Current")).toBeNull();
  expect(first.getByRole("link", { name: "Version 1" }).getAttribute("aria-current")).toBeNull();
  const created = document.querySelector("time[datetime='2026-01-02T10:00:00.000Z']");
  expect(created?.textContent).toMatch(/2026/);

  // Files with size and download (paths with spaces and `/` encoded correctly), renditions listed.
  const files = panel(page, "Files");
  expect(files.getByText("hull-v2.png")).toBeTruthy();
  expect(files.getByText("Main file")).toBeTruthy();
  expect(files.getByText("image/png · 3 MB")).toBeTruthy();
  expect(files.getByRole("link", { name: "Download hull-v2.png" }).getAttribute("href")).toBe(
    `/api/v1/assets/${HULL.id}/versions/2/files/hull-v2.png`,
  );
  expect(
    files.getByRole("link", { name: "Download textures/paint 1.png" }).getAttribute("href"),
  ).toBe(`/api/v1/assets/${HULL.id}/versions/2/files/textures/paint%201.png`);
  expect(await files.findByText("thumb-256")).toBeTruthy();
  expect(files.getByText("generated · 900 B")).toBeTruthy();
  expect(files.getByRole("link", { name: "Open rendition thumb-256" }).getAttribute("href")).toBe(
    `/api/v1/blobs/${THUMB_2}`,
  );

  // The image viewer shows the main file with the dimensions from the metadata; without thumb-1024 it loads the original right away.
  const viewer = within(await page.findByRole("application", { name: "Image view: Hull" }));
  expect(viewer.getByRole("img", { name: "Hull" }).getAttribute("src")).toBe(
    `/api/v1/assets/${HULL.id}/versions/2/files/hull-v2.png`,
  );
  expect(
    within(page.getByRole("region", { name: "Image viewer" })).getByText("1,024 × 768 px"),
  ).toBeTruthy();
  expect(page.queryByText("No preview for this file type yet.")).toBeNull();
  expect(routes(calls)).toContain("GET /assets/by-ref");
  expect(calledWith(calls, "GET /assets/by-ref")?.query.get("ref")).toBe("starfield/hull");
}, 30_000);

test("without a viewer for the main file: file info and download (F-33)", async () => {
  const archive = version(HULL.id, 2, {
    files: [
      {
        path: "hull.zip",
        sha256: "d".repeat(64),
        role: "main",
        size: 5000,
        mime: "application/zip",
      },
    ],
  });
  server([V1, archive]);
  const { page } = await detail();

  expect((await page.findByRole("link", { name: "Download" })).getAttribute("href")).toBe(
    `/api/v1/assets/${HULL.id}/versions/2/files/hull.zip`,
  );
  expect(page.getByText("No preview for this file type yet.")).toBeTruthy();
  expect(page.queryByRole("application")).toBeNull();
});

test("switching versions: the address carries ?v, panels follow, the back button returns", async () => {
  const calls = server();
  const { router, page } = await detail();

  fireEvent.click(page.getByRole("link", { name: "Version 1" }));
  await page.findByText("Showing version 1");
  // The list's link stays in the "Versions" tab.
  expect(router.state.location.search).toEqual({ v: 1, tab: "versions" });
  expect(page.getByRole("link", { name: "Version 1" }).getAttribute("aria-current")).toBeTruthy();
  expect(page.getByRole("link", { name: "Version 2" }).getAttribute("aria-current")).toBeNull();
  // Status, files, metadata and renditions are those of version 1.
  expect(page.getByText("Draft", { selector: "header li *" })).toBeTruthy();
  expect(panel(page, "Files").getByText("hull.png")).toBeTruthy();
  expect(panel(page, "Files").queryByText("hull-v2.png")).toBeNull();
  expect(panel(page, "Metadata").getByText("512 × 512 px")).toBeTruthy();
  expect(page.queryByText(PROMPT)).toBeNull();
  await waitFor(() =>
    expect(routes(calls)).toContain(`GET /assets/${HULL.id}/versions/1/renditions`),
  );

  router.history.back();
  await page.findByText("Showing version 2 (current)");
  expect(router.state.location.search).toEqual({});
});

test("switching to another asset starts fresh: a started comment does not move along", async () => {
  server([V1, V2], {
    versions: { [HULL.id]: [V1, V2], [ANCHOR.id]: [version(ANCHOR.id, 1)] },
  });
  const { router, page } = await detail();
  const go = (asset: string) =>
    act(() =>
      router.navigate({ to: "/p/$project/a/$asset", params: { project: "starfield", asset } }),
    );
  // Both assets are loaded, so a switch needs no loading state in which the page would start fresh anyway.
  await go("anchor");
  await page.findByRole("heading", { name: "Anchor", level: 1 });
  await go("hull");
  await page.findByRole("heading", { name: "Hull", level: 1 });

  fireEvent.click(page.getByRole("button", { name: /Write a comment/ }));
  fireEvent.change(page.getByRole("textbox", { name: "New comment" }), {
    target: { value: "Draft for Hull" },
  });
  await go("anchor");
  await page.findByRole("heading", { name: "Anchor", level: 1 });
  expect(page.queryByRole("textbox", { name: "New comment" })).toBeNull();
  expect(page.getByRole("button", { name: /Write a comment/ })).toBeTruthy();

  // Back to Hull: the draft is gone there too.
  await go("hull");
  await page.findByRole("heading", { name: "Hull", level: 1 });
  expect(page.queryByRole("textbox", { name: "New comment" })).toBeNull();
});

test("?v in the address: a known version is shown, unknown and invalid ones are not mixed up", async () => {
  server();
  const { router, page } = await detail("/p/starfield/a/hull?v=1");
  expect(page.getByText("Showing version 1")).toBeTruthy();
  expect(panel(page, "Files").getByText("hull.png")).toBeTruthy();

  // Version 9 does not exist: a notice instead of a silent substitute; the link leads to the current version.
  router.history.push("/p/starfield/a/hull?v=9");
  await page.findByText("Version 9 does not exist");
  expect(page.queryByRole("region", { name: "Files" })).toBeNull();
  expect(page.getByRole("region", { name: "Versions" })).toBeTruthy(); // the list stays for choosing
  fireEvent.click(page.getByRole("link", { name: "Show current version" }));
  await page.findByText("Showing version 2 (current)");
  expect(router.state.location.search).toEqual({});

  // Not a number: the current version as without a value, no error.
  router.history.push("/p/starfield/a/hull?v=abc");
  await page.findByText("Showing version 2 (current)");
});

test("making an older version current: the list updates, the asset list shows its thumbnail", async () => {
  const calls = server();
  const router = renderApp("/library?project=starfield");
  const page = await main();

  // From the library via a card to the detail page (cards are links).
  const link = await page.findByRole("link", { name: "Hull" });
  expect(link.getAttribute("href")).toBe("/p/starfield/a/hull");
  const thumbnail = () =>
    document.querySelector<HTMLImageElement>("main [data-hit-id] img")?.getAttribute("src");
  await waitFor(() => expect(thumbnail()).toBe(`/api/v1/blobs/${THUMB_2}`));
  fireEvent.click(link);
  await page.findByRole("region", { name: "Versions" });
  expect(router.state.location.pathname).toBe("/p/starfield/a/hull");

  fireEvent.click(page.getByRole("button", { name: "Make version 1 current" }));
  const versions = () =>
    panel(page, "Versions")
      .getAllByRole("listitem")
      .map((li) => within(li)) as [ReturnType<typeof within>, ReturnType<typeof within>];
  await waitFor(() => expect(versions()[1].queryByText("Current")).toBeTruthy());
  expect(calledWith(calls, `POST /assets/${HULL.id}/versions/1/make-current`)).toBeTruthy();
  const [second, first] = versions();
  expect(second.queryByText("Current")).toBeNull();
  expect(second.getByRole("button", { name: "Make version 2 current" })).toBeTruthy();
  expect(first.queryByRole("button")).toBeNull();

  // Back to the list: it refetches (instead of showing the earlier cache) and shows the thumbnail of version 1.
  const searches = () => calls.filter((c) => c.route === "GET /search").length;
  const before = searches();
  router.history.back();
  await waitFor(() => expect(thumbnail()).toBe(`/api/v1/blobs/${THUMB_1}`));
  expect(searches()).toBeGreaterThan(before);
});

test("version list stays valid for 30 s: returning to the detail page triggers no new query", async () => {
  const calls = server();
  const { page } = await detail();
  const listCalls = () => routes(calls).filter((r) => r === `GET /assets/${HULL.id}/versions`);
  expect(listCalls()).toHaveLength(1);

  // To the project page and back to the detail page: the asset itself reloads, the versions come from the cache.
  fireEvent.click(page.getByRole("link", { name: "Starfield" }));
  fireEvent.click(await page.findByRole("link", { name: "Hull" }));
  await page.findByRole("region", { name: "Versions" });
  await page.findByRole("heading", { name: "Hull", level: 1 });
  expect(listCalls()).toHaveLength(1);
});

test("new version while the version list is still cached: no “Version 2 does not exist”, the list reloads", async () => {
  // At first the server only knows version 1; the asset points to it.
  const one = { ...HULL, currentVersion: 1, status: "draft" as const };
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [one],
    versions: { [HULL.id]: [V1] },
    renditions: RENDITIONS,
    cast: { starfield: { items: [castEntry("starfield", "Hull")] } },
  });
  const router = renderApp("/p/starfield/a/hull");
  const page = await main();
  await page.findByRole("region", { name: "Versions" });
  expect(page.getByText("Showing version 1 (current)")).toBeTruthy();

  // An agent creates version 2: asset and list know it from now on, the list in the page's cache does not yet.
  const live = fetch;
  let listFetches = 0; // version list queries since version 2 exists
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      if (path.endsWith("/assets/by-ref"))
        return Promise.resolve(Response.json({ ...one, currentVersion: 2 }));
      if (path.endsWith(`/assets/${HULL.id}/versions`)) {
        listFetches++;
        return Promise.resolve(Response.json({ items: [V1, V2] }));
      }
      return live(request);
    }),
  );

  // Away and back within the 30 s: the asset reloads (version 2), the versions would come from the cache.
  // The message "Version 2 does not exist" must not appear even briefly.
  let sawMissing = false;
  const watcher = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes)
        if (node.textContent?.includes("does not exist")) sawMissing = true;
    }
  });
  watcher.observe(document.body, { childList: true, subtree: true });
  fireEvent.click(page.getByRole("link", { name: "Starfield" }));
  fireEvent.click(await page.findByRole("link", { name: "Hull" }));
  // Instead the list reloads, and the page shows version 2.
  expect(await page.findByText("Showing version 2 (current)")).toBeTruthy();
  watcher.disconnect();
  expect(sawMissing).toBe(false);
  expect(panel(page, "Versions").getAllByRole("listitem")).toHaveLength(2);
  expect(router.state.location.pathname).toBe("/p/starfield/a/hull");
  // Exactly one query (the earlier list came from the cache) and no endless loop.
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(listFetches).toBe(1);
});

test("a version that does not exist (?v=9) stays “does not exist” without reloading the list over and over", async () => {
  const calls = server();
  const { page } = await detail("/p/starfield/a/hull?v=9");
  expect(page.getByText("Version 9 does not exist")).toBeTruthy();
  const lists = () => calls.filter((c) => c.route === `GET /assets/${HULL.id}/versions`).length;
  expect(lists()).toBe(1); // the list came fresh, after the asset: nothing to reload
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(lists()).toBe(1);
});

test("change to the asset: the caller does not wait for the lists to reload", async () => {
  const queryClient = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  // An open list whose reload hangs (slow network, many pages).
  let release = () => {};
  const blocked = new Promise<null>((resolve) => {
    release = () => resolve(null);
  });
  const key = [...ASSETS_KEY, "search"];
  queryClient.setQueryData(key, "alt");
  const stop = new QueryObserver(queryClient, { queryKey: key, queryFn: () => blocked }).subscribe(
    () => {},
  );
  try {
    const { result } = renderHook(() => useAssetUpdate(), { wrapper });
    const saved = { ...HULL, name: "Hull new" } as Asset;
    const outcome = await Promise.race([
      Promise.resolve(result.current(saved)).then(() => "fertig"),
      new Promise((resolve) => setTimeout(() => resolve("wartet"), 200)),
    ]);
    expect(outcome).toBe("fertig");
    // The asset is at its address right away, the list is marked stale and reloads in the background.
    expect(queryClient.getQueryData(assetQuery("starfield", "hull").queryKey)).toBe(saved);
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(key)?.fetchStatus).toBe("fetching");
  } finally {
    stop();
    release();
  }
});

test("editing name and description in place; Esc discards; the address stays", async () => {
  const calls = server();
  const { router, page } = await detail();

  fireEvent.click(page.getByRole("button", { name: "Edit name" }));
  const name = page.getByLabelText("Name") as HTMLInputElement;
  expect(document.activeElement).toBe(name);
  expect(name.value).toBe("Hull");
  type("Name", "Bergeschlepper Rumpf");
  fireEvent.keyDown(name, { key: "Escape" });
  expect(page.getByRole("heading", { name: "Hull", level: 1 })).toBeTruthy();
  expect(document.activeElement).toBe(page.getByRole("button", { name: "Edit name" }));
  expect(routes(calls)).not.toContain(`PATCH /assets/${HULL.id}`);

  fireEvent.click(page.getByRole("button", { name: "Edit name" }));
  type("Name", "  Bergeschlepper Rumpf  ");
  fireEvent.submit(page.getByLabelText("Name"));
  await page.findByRole("heading", { name: "Bergeschlepper Rumpf", level: 1 });
  expect(calledWith(calls, `PATCH /assets/${HULL.id}`)?.body).toEqual({
    name: "Bergeschlepper Rumpf",
  });
  expect(router.state.location.pathname).toBe("/p/starfield/a/hull"); // the slug stays

  fireEvent.click(page.getByRole("button", { name: "Edit description" }));
  type("Description", "Neu\nzweite Zeile");
  fireEvent.click(page.getByRole("button", { name: "Save" }));
  await page.findByText(/zweite Zeile/);
  expect(calls.filter((c) => c.route === `PATCH /assets/${HULL.id}`).at(-1)?.body).toEqual({
    description: "Neu\nzweite Zeile",
  });

  // Clearing the description: placeholder; saving unchanged sends nothing.
  fireEvent.click(page.getByRole("button", { name: "Edit description" }));
  type("Description", "");
  fireEvent.click(page.getByRole("button", { name: "Save" }));
  await page.findByText("No description");
  const patches = () => routes(calls).filter((r) => r.startsWith("PATCH")).length;
  const before = patches();
  fireEvent.click(page.getByRole("button", { name: "Edit description" }));
  fireEvent.click(page.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(page.queryByLabelText("Description")).toBeNull());
  expect(patches()).toBe(before);
});

test("error on saving: message, the field stays open with the input", async () => {
  server([V1, V2], { failing: [`PATCH /assets/${HULL.id}`] });
  const { page } = await detail();

  fireEvent.click(page.getByRole("button", { name: "Edit name" }));
  type("Name", "Neuer Name");
  fireEvent.click(page.getByRole("button", { name: "Save" }));

  expect((await page.findByRole("alert")).textContent).toBe("Internal server error");
  expect((page.getByLabelText("Name") as HTMLInputElement).value).toBe("Neuer Name");
  expect(page.queryByRole("heading", { name: "Neuer Name" })).toBeNull();
});

test("tags: suggestions from existing tags, add (normalized), remove", async () => {
  const calls = server();
  const { page } = await detail();
  const tags = () => page.queryByRole("list", { name: "Tags" })?.textContent;
  const field = page.getByLabelText("Add tag");

  // Suggestions only once the field is used; without the tags the asset already has.
  expect(routes(calls)).not.toContain("GET /tags");
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: "s" } });
  await waitFor(() =>
    expect(
      [...document.querySelectorAll("datalist option")].map((o) => o.getAttribute("value")),
    ).toEqual(["style/lowpoly", "style"]),
  );

  fireEvent.change(field, { target: { value: " Style/Lowpoly " } });
  fireEvent.click(page.getByRole("button", { name: "Add" }));
  await waitFor(() => expect(tags()).toBe("shipstyle/lowpoly"));
  expect(calledWith(calls, `PUT /assets/${HULL.id}/tags`)?.body).toEqual({
    tags: ["ship", "style/lowpoly"],
  });
  expect((field as HTMLInputElement).value).toBe(""); // cleared only after saving

  fireEvent.click(page.getByRole("button", { name: "Remove tag ship" }));
  await waitFor(() => expect(tags()).toBe("style/lowpoly"));
  expect(calls.filter((c) => c.route.startsWith("PUT")).at(-1)?.body).toEqual({
    tags: ["style/lowpoly"],
  });
  // Changes to tags renew the suggestions (frequencies).
  await waitFor(() =>
    expect(routes(calls).filter((r) => r === "GET /tags").length).toBeGreaterThan(1),
  );
});

test("tags: invalid and duplicate ones do not go to the server", async () => {
  const calls = server();
  const { page } = await detail();
  const field = page.getByLabelText("Add tag");
  const puts = () => routes(calls).filter((r) => r.startsWith("PUT")).length;

  fireEvent.change(field, { target: { value: "no good!" } });
  fireEvent.click(page.getByRole("button", { name: "Add" }));
  expect((await page.findByRole("alert")).textContent).toContain("Tags may contain letters");
  expect((field as HTMLInputElement).value).toBe("no good!");
  fireEvent.change(field, { target: { value: "x" } });
  expect(page.queryByRole("alert")).toBeNull();

  fireEvent.change(field, { target: { value: "SHIP" } });
  fireEvent.click(page.getByRole("button", { name: "Add" }));
  await waitFor(() => expect((field as HTMLInputElement).value).toBe(""));
  expect(puts()).toBe(0);
});

test("moving changes the address; if the slug is taken it follows the new one; ?v stays", async () => {
  const taken = hit("moon-base", "Hull");
  const calls = fakeServer({
    loggedIn: true,
    projects: [SPACE, MOON, OLD],
    assets: [HULL, taken],
    versions: { [HULL.id]: [V1, V2] },
    renditions: RENDITIONS,
  });
  const { router, page } = await detail("/p/starfield/a/hull?v=1");

  await chooseAssetAction("Move");
  const dialog = within(await screen.findByRole("dialog", { name: "Move asset" }));
  // Archived projects and the own one are not offered.
  expect(
    [...(screen.getByLabelText("Target project") as HTMLSelectElement).options].map((o) => o.text),
  ).toEqual(["Moon Base"]);
  fireEvent.click(dialog.getByRole("button", { name: "Move" }));

  await waitFor(() => expect(router.state.location.pathname).toBe("/p/moon-base/a/hull-2"));
  expect(calledWith(calls, `POST /assets/${HULL.id}/move`)?.body).toEqual({ project: "moon-base" });
  expect(router.state.location.search).toEqual({ v: 1 });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  // The page shows the asset at the new address, without a 404 in between.
  expect(page.getByRole("heading", { name: "Hull", level: 1 })).toBeTruthy();
  expect(page.getByRole("link", { name: "Moon Base" }).getAttribute("href")).toBe("/p/moon-base");
  expect(page.getByText("Showing version 1")).toBeTruthy();
  expect(page.queryByText("Page not found")).toBeNull();
  expect(
    calls.filter((c) => c.route === "GET /assets/by-ref").map((c) => c.query.get("ref")),
  ).not.toContain("starfield/hull-2");
});

test("moving: without another active project there is no choice", async () => {
  fakeServer({
    loggedIn: true,
    projects: [SPACE, OLD],
    assets: [HULL],
    versions: { [HULL.id]: [V1, V2] },
  });
  await detail();

  await chooseAssetAction("Move");
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText("There is no other active project to move to.")).toBeTruthy();
  expect((dialog.getByRole("button", { name: "Move" }) as HTMLButtonElement).disabled).toBe(true);
});

test("archive and restore", async () => {
  const calls = server();
  const { page } = await detail();
  expect(page.queryByText("Archived")).toBeNull();

  await chooseAssetAction("Archive");
  await page.findByText("Archived");
  expect(routes(calls)).toContain(`POST /assets/${HULL.id}/archive`);

  // In the menu the entry is now called "Restore".
  await chooseAssetAction("Restore");
  await waitFor(() => expect(page.queryByText("Archived")).toBeNull());
  expect(routes(calls)).toContain(`POST /assets/${HULL.id}/unarchive`);
  expect((await assetMenu()).getByRole("menuitem", { name: "Archive" })).toBeTruthy();
});

test("deletion suggestion: notice with reason, dismiss; then to the trash and back", async () => {
  const suggested = {
    at: "2026-01-01T00:00:00.000Z",
    by: { id: "u-bot", handle: "bot", name: "Bot", kind: "agent" as const },
    reason: "Doppelt",
  };
  const calls = server(undefined, {
    assets: [{ ...HULL, deletionSuggestion: suggested }, ANCHOR],
  });
  const { page } = await detail();
  await page.findByText(/Bot suggests deleting it/);
  fireEvent.click(page.getByRole("button", { name: "Dismiss" }));
  await waitFor(() => expect(page.queryByText(/suggests deleting/)).toBeNull());
  expect(routes(calls)).toContain(`DELETE /assets/${HULL.id}/deletion-suggestion`);

  await chooseAssetAction("Move to trash");
  await page.findByText("In the trash");
  fireEvent.click(page.getByRole("button", { name: "Restore" }));
  await waitFor(() => expect(page.queryByText("In the trash")).toBeNull());
  expect(routes(calls)).toContain(`POST /assets/${HULL.id}/restore`);
});

test("metadata: prompt highlighted and copyable, extracted values, free metadata and provenance as JSON", async () => {
  server();
  const { page } = await detail();
  const metadata = panel(page, "Metadata");

  expect(metadata.getByRole("heading", { name: "Prompt" })).toBeTruthy();
  expect(metadata.getByText(PROMPT)).toBeTruthy();
  expect(metadata.getByText("blurry")).toBeTruthy();
  const facts = Object.fromEntries(
    [...document.querySelectorAll("section dl dt")].map((dt) => [
      dt.textContent,
      dt.nextElementSibling?.textContent,
    ]),
  );
  expect(facts).toEqual({
    Size: "3 MB",
    Format: "PNG",
    Dimensions: "1,024 × 768 px",
    Tool: "ComfyUI",
    Seed: "42",
    Steps: "20",
  });
  const json = [...document.querySelectorAll("section pre")].map((pre) => pre.textContent);
  expect(json).toEqual([
    JSON.stringify({ style: "lowpoly" }, null, 2),
    JSON.stringify(V2.provenance, null, 2),
  ]);

  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  // The shared `CopyButton`: the name says what is copied, the result is announced.
  const copy = metadata.getByRole("button", { name: "Copy prompt" });
  expect(copy.textContent).toBe("Copy");
  fireEvent.click(copy);
  expect((await metadata.findByRole("status")).textContent).toBe("Copied");
  expect(copy.textContent).toBe("Copied");
  expect(writeText).toHaveBeenCalledWith(PROMPT);
});

test("metadata of a .blend: triangles and dimensions name the preview as their source", async () => {
  const ship = version(HULL.id, 1, {
    files: [
      {
        path: "ship.blend",
        sha256: "d".repeat(64),
        role: "main",
        size: 10 * 1024,
        mime: "application/x-blender",
      },
    ],
    metadata: {
      auto: {
        model: {
          meshes: 1,
          triangles: 12,
          materials: 1,
          textures: 0,
          animations: 0,
          boundingBox: { size: [2, 1, 0.5] },
          source: "preview-glb",
        },
      },
    },
  });
  // Without a preview rendition the viewer shows the file info; this is about the panel.
  server([ship], { renditions: { [`${HULL.id}/1`]: { status: "none", items: [] } } });
  const { page } = await detail("/p/starfield/a/hull?v=1");
  expect(panel(page, "Metadata").getByText("preview-glb")).toBeTruthy();

  const facts = Object.fromEntries(
    [...document.querySelectorAll("section dl dt")].map((dt) => [
      dt.textContent,
      dt.nextElementSibling?.textContent,
    ]),
  );
  expect(facts).toEqual({
    Size: "10 KB",
    Format: "application/x-blender",
    Triangles: "12",
    Meshes: "1",
    Materials: "1",
    Textures: "0",
    Animations: "0",
    "Bounding box": "2 × 1 × 0.5 m",
    "Measured on": "preview-glb",
  });
});

test("metadata: prompt from the provenance if the file has none; extraction notes in English", async () => {
  const bare = version(HULL.id, 1, {
    provenance: { prompt: "vom Agenten gesetzt" },
    metadata: {
      auto: {
        warnings: [
          { code: "image_unreadable", params: { detail: "unsupported image format" } },
          // From before the codes: the legacy German sentence is recognized and translated, so it stays German here.
          "Datei größer als 100 MB, keine automatischen Metadaten",
        ],
      },
    },
  });
  server([bare], {});
  const { page } = await detail("/p/starfield/a/hull?v=1");
  const metadata = panel(page, "Metadata");

  expect(metadata.getByText("vom Agenten gesetzt", { selector: "p" })).toBeTruthy();
  expect([...metadata.getAllByRole("listitem")].map((item) => item.textContent)).toEqual([
    "Image not readable (unsupported image format)",
    "File larger than 100 MB, no metadata read",
  ]);
  // The English UI shows no German notes.
  expect(metadata.queryByText(/nicht lesbar|größer als/)).toBeNull();
  // No free metadata: no empty block.
  expect(metadata.queryByText("Free metadata")).toBeNull();
});

test("file missing from storage: notice and rendition error in English, nothing German", async () => {
  const missing = version(HULL.id, 1, {
    metadata: { auto: { warnings: [{ code: "blob_missing" }] } },
  });
  const failed: RenditionList = { status: "failed", error: { code: "blob_missing" }, items: [] };
  server([missing], { renditions: { [`${HULL.id}/1`]: failed } });
  const { page } = await detail("/p/starfield/a/hull?v=1");

  const metadata = panel(page, "Metadata");
  expect(metadata.getByText("The file is missing from storage")).toBeTruthy();
  const files = panel(page, "Files");
  await files.findByRole("alert");
  expect(files.getByText("The file is missing from storage")).toBeTruthy();
  expect(page.queryByText(/fehlt|nicht gefunden|nicht lesbar/)).toBeNull();
});

test("free metadata, provenance and prompt are shown as text, never as HTML", async () => {
  const evil = "<img src=x onerror=alert(1)><script>alert(2)</script>";
  const v = version(HULL.id, 1, {
    metadata: { note: evil, auto: { generator: { prompt: evil } } },
    provenance: { tool: evil },
  });
  server([v], {});
  const { page } = await detail("/p/starfield/a/hull?v=1");

  expect(document.querySelector("main img[src='x']")).toBeNull();
  expect(document.querySelector("main script")).toBeNull();
  const pres = [...document.querySelectorAll("main pre")].map((pre) => pre.textContent);
  expect(pres).toEqual([
    JSON.stringify({ note: evil }, null, 2),
    JSON.stringify({ tool: evil }, null, 2),
  ]);
  expect(panel(page, "Metadata").getByText(evil, { selector: "p" })).toBeTruthy();
});

test("renditions: generation state and errors are shown", async () => {
  const pending: RenditionList = { status: "pending", items: [] };
  const failed: RenditionList = {
    status: "failed",
    error: { code: "job_timeout", params: { seconds: 120 } },
    items: [],
  };
  server([V1, V2], {
    renditions: { [`${HULL.id}/1`]: pending, [`${HULL.id}/2`]: failed },
  });
  const { page } = await detail();

  const files = panel(page, "Files");
  expect((await files.findByRole("alert")).textContent).toContain(
    "Generating the renditions failed.",
  );
  expect(files.getByText("Took longer than 120 s and was stopped")).toBeTruthy();
  expect(files.queryByText("No renditions")).toBeNull();

  fireEvent.click(page.getByRole("link", { name: "Version 1" }));
  expect((await files.findByRole("status")).textContent).toBe("Renditions are being generated …");
});

test.each([
  ["500", "failing"],
  ["network error", "offline"],
] as const)(
  "if only the refetch of the renditions fails, they stay in the files panel (%s)",
  async (_kind, how) => {
    const failures = { failing: [] as string[], offline: [] as string[] };
    server([V1, V2], failures);
    const { router, page } = await detail();
    const files = panel(page, "Files");
    expect(await files.findByText("thumb-256")).toBeTruthy();

    failures[how].push(`GET /assets/${HULL.id}/versions/2/renditions`);
    const queryClient = router.options.context.queryClient;
    await refetchOnce(queryClient);

    const state = queryClient.getQueryState(renditionsQuery(HULL.id, 2).queryKey);
    expect([state?.status, state?.data !== undefined]).toEqual(["error", true]); // failed, data still there
    expect(files.queryByRole("alert")).toBeNull();
    expect(files.getByText("thumb-256")).toBeTruthy();
  },
);

test("renditions without data: error in the files panel, then try again", async () => {
  const failing = [`GET /assets/${HULL.id}/versions/2/renditions`];
  server([V1, V2], { failing });
  const { page } = await detail();

  const files = panel(page, "Files");
  const alert = await files.findByRole("alert");
  expect(alert.textContent).toBe("Internal server errorTry again");
  expect(files.getByText("hull-v2.png")).toBeTruthy(); // the rest of the panel stays
  expect(files.queryByText("thumb-256")).toBeNull();

  failing.length = 0;
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  expect(await files.findByText("thumb-256")).toBeTruthy();
  expect(files.queryByRole("alert")).toBeNull();
}, 15_000); // the query retry waits a second before giving up

test("renditions are polled while generation is running", async () => {
  server([V1, V2], { renditions: { [`${HULL.id}/2`]: { status: "pending", items: [] } } });
  const served = globalThis.fetch;
  let polls = 0;
  // From the second query on, the renditions are done.
  vi.stubGlobal(
    "fetch",
    vi.fn(async (request: Request) =>
      new URL(request.url).pathname.endsWith("/versions/2/renditions") && ++polls > 1
        ? Response.json(rendition(THUMB_2))
        : served(request),
    ),
  );
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const { page } = await detail();
    const files = panel(page, "Files");
    await files.findByText("Renditions are being generated …");

    await vi.advanceTimersByTimeAsync(3100);
    await files.findByText("thumb-256");
    expect(files.queryByText("Renditions are being generated …")).toBeNull();
    // Done: no further query.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(polls).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

test("metadata appear without reloading as soon as rendition generation ends", async () => {
  const fresh = { ...V2, metadata: {} }; // the metadata job has not finished yet
  server([V1, fresh], { renditions: { [`${HULL.id}/2`]: { status: "pending", items: [] } } });
  const served = globalThis.fetch;
  let polls = 0;
  let loads = 0;
  // From the second query on, the renditions are done and the versions come with the metadata.
  vi.stubGlobal(
    "fetch",
    vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/versions/2/renditions") && ++polls > 1) {
        return Response.json(rendition(THUMB_2));
      }
      if (path.endsWith(`/assets/${HULL.id}/versions`) && ++loads > 1) {
        return Response.json({ items: [V1, V2] });
      }
      return served(request);
    }),
  );
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const { page } = await detail();
    const metadata = panel(page, "Metadata");
    await panel(page, "Files").findByText("Renditions are being generated …");
    expect(metadata.queryByText(PROMPT)).toBeNull();
    expect(loads).toBe(1);

    await vi.advanceTimersByTimeAsync(3100);
    await metadata.findByText(PROMPT, { exact: false });
    expect(loads).toBe(2);
    // After that it is quiet: neither renditions nor versions are queried further.
    await vi.advanceTimersByTimeAsync(10_000);
    expect([polls, loads]).toEqual([2, 2]);
  } finally {
    vi.useRealTimers();
  }
});

test("if only the refresh fails, the page stays with the last state", async () => {
  const failing: string[] = [];
  const calls = server([V1, V2], { failing });
  const router = renderApp("/p/starfield/a/hull");
  const page = await main();
  await page.findByRole("heading", { name: "Hull", level: 1 });
  await page.findByRole("region", { name: "Versions" });

  // Both queries fail in the background (after one retry): the page keeps showing everything.
  failing.push("GET /assets/by-ref", `GET /assets/${HULL.id}/versions`);
  const before = calls.length;
  await router.options.context.queryClient.invalidateQueries();
  await waitFor(
    () => {
      const failed = calls.slice(before).filter((c) => failing.includes(c.route));
      expect(failed.length).toBeGreaterThanOrEqual(4); // two queries, each with one retry
    },
    { timeout: 4000 },
  );
  await new Promise((resolve) => setTimeout(resolve, 50));

  expect(page.queryByRole("alert")).toBeNull();
  expect(page.getByRole("heading", { name: "Hull", level: 1 })).toBeTruthy();
  expect(panel(page, "Versions").getAllByRole("listitem")).toHaveLength(2);
  expect(panel(page, "Files").getByText("hull-v2.png")).toBeTruthy();
});

test("404 on a background refresh: the deleted asset disappears, the 404 page appears", async () => {
  const calls = server();
  const router = renderApp("/p/starfield/a/hull");
  const page = await main();
  await page.findByRole("heading", { name: "Hull", level: 1 });
  await page.findByRole("region", { name: "Versions" });

  // Someone deletes the asset: on the next refresh the server answers 404.
  const live = fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      return new URL(request.url).pathname.endsWith("/assets/by-ref")
        ? Promise.resolve(
            Response.json({ error: { code: "not_found", message: "not_found" } }, { status: 404 }),
          )
        : live(request);
    }),
  );
  await refetchOnce(router.options.context.queryClient);

  expect(await screen.findByRole("heading", { name: "Page not found" })).toBeTruthy();
  expect(page.queryByRole("heading", { name: "Hull", level: 1 })).toBeNull();
  expect(calls.some((c) => c.route === "GET /assets/by-ref")).toBe(true);
});

test("asset without a version: notice, no panels", async () => {
  const empty = hit("starfield", "Hull", { currentVersion: null, status: null });
  fakeServer({ loggedIn: true, projects: [SPACE], assets: [empty], versions: {} });
  const router = renderApp("/p/starfield/a/hull");
  const page = await main();

  await page.findByText("No versions yet");
  // Only description, tags and guest links (without a version there is nothing to show, compare or comment on).
  expect(
    page
      .getAllByRole("region")
      .map(
        (region) =>
          region.getAttribute("aria-labelledby") && region.querySelector("h2")?.textContent,
      ),
  ).toEqual(["Description and tags", "Guest links"]);
  // Header and actions are there anyway.
  expect((await assetMenu()).getByRole("menuitem", { name: "Move" })).toBeTruthy();
  router.history.push("/p/starfield/a/hull?v=2");
  await page.findByText("Version 2 does not exist");
  expect(page.queryByRole("link", { name: "Show current version" })).toBeNull();
});

test("unknown asset or project: 404 page", async () => {
  server();
  const router = renderApp("/p/starfield/a/does-not-exist");
  expect(await screen.findByRole("heading", { name: "Page not found" })).toBeTruthy();

  router.history.push("/p/nirgends/a/hull");
  await waitFor(() => expect(router.state.location.pathname).toBe("/p/nirgends/a/hull"));
  expect(await screen.findByRole("heading", { name: "Page not found" })).toBeTruthy();
});

/** A run of Hull (ADR 0021): a set targeting Hull, by default with two candidates and no pick. */
function run(name: string, fields: Partial<AssetRun> = {}): AssetRun {
  const slug = name.toLowerCase().replace(/\W+/g, "-");
  return {
    id: `set-${slug}`,
    ref: `starfield/${slug}`,
    projectSlug: "starfield",
    slug,
    name,
    createdAt: "2026-01-03T10:00:00.000Z",
    candidates: 2,
    favorite: null,
    pick: null,
    decision: null,
    raw: false,
    current: false,
    url: `http://localhost:3000/p/starfield/sets/${slug}`,
    ...fields,
  };
}
/** Per run the first line and the details below it (count, pick, raw material), in list order. */
const runLines = (page: ReturnType<typeof within>) =>
  panel(page, "Runs")
    .getAllByRole("listitem")
    .map((item) => {
      const [head, details] = item.children;
      return [head?.textContent, ...[...(details?.children ?? [])].map((el) => el.textContent)];
    });

test("runs (ADR 0021): the run of the current version first, “From set …”; per run count, pick, raw material and the way to the set", async () => {
  const calls = server([V1, V2], {
    runs: {
      [HULL.id]: [
        run("Hull, run 3", {
          candidates: 4,
          favorite: 1,
          pick: 3,
          decision: "picked",
          current: true,
        }),
        run("Hull, run 2", { favorite: 2, pick: 2, raw: true }),
        run("Hull, run 1", { candidates: 1 }),
        run("Hull, run 0", { candidates: 3, decision: "none" }),
      ],
    },
  });
  const { page } = await detail();

  // Next to the viewer, right after the versions.
  const runs = await page.findByRole("region", { name: "Runs" });
  const headings = page.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
  expect(headings.indexOf("Runs")).toBe(headings.indexOf("Description and tags") + 1);
  expect(calledWith(calls, `GET /assets/${HULL.id}/runs`)).toBeTruthy();

  // "Picked" only after a decision, then with a differing favorite; without a decision the favorite.
  expect(runLines(page)).toEqual([
    ["From set Hull, run 3 · 3 more candidates", "Picked: #3 · Agent's favorite: #1"],
    ["Hull, run 2", "2 candidates", "Agent's favorite: #2", "Raw material"],
    ["Hull, run 1", "1 candidate", "No pick yet"],
    ["Hull, run 0", "3 candidates", "Decided: none fits"],
  ]);
  // The name leads to the set's page; "Take" is the second click there.
  expect(
    within(runs)
      .getAllByRole("link")
      .map((link) => [link.textContent, link.getAttribute("href")]),
  ).toEqual([
    ["Hull, run 3", "/p/starfield/sets/hull-run-3"],
    ["Hull, run 2", "/p/starfield/sets/hull-run-2"],
    ["Hull, run 1", "/p/starfield/sets/hull-run-1"],
    ["Hull, run 0", "/p/starfield/sets/hull-run-0"],
  ]);
});

test("runs: without runs and when they fail to load, the section is left out without a message", async () => {
  const calls = server();
  const { page } = await detail();
  await waitFor(() => expect(calledWith(calls, `GET /assets/${HULL.id}/runs`)).toBeTruthy());
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(page.queryByRole("region", { name: "Runs" })).toBeNull();
  cleanup();

  // An error (after one retry) shows nothing; the rest of the page stays.
  const runs = { [HULL.id]: [run("Hull, run 1", { current: true })] };
  const failing = server([V1, V2], { runs, failing: [`GET /assets/${HULL.id}/runs`] });
  const again = await detail();
  await waitFor(
    () => expect(failing.filter((c) => c.route === `GET /assets/${HULL.id}/runs`)).toHaveLength(2),
    { timeout: 4000 },
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(again.page.queryByRole("region", { name: "Runs" })).toBeNull();
  expect(again.page.queryByRole("alert")).toBeNull();
  expect(panel(again.page, "Versions").getAllByRole("listitem")).toHaveLength(2);
});

test("runs live under ASSETS_KEY: after a decision the newly picked run comes first; without further candidates no count", async () => {
  const runs = {
    [HULL.id]: [
      run("Hull, run 2", { candidates: 1, favorite: 1, pick: 1, current: true }),
      run("Hull, run 1", { favorite: 1, pick: 1 }),
    ],
  };
  server([V1, V2], { runs });
  const { router, page } = await detail();
  await page.findByRole("region", { name: "Runs" });
  expect(runLines(page)).toEqual([
    ["From set Hull, run 2", "Agent's favorite: #1"],
    ["Hull, run 1", "2 candidates", "Agent's favorite: #1"],
  ]);

  // Someone takes #2 in run 1 (the set's page then refreshes `ASSETS_KEY`): run 1 is now the current one.
  runs[HULL.id] = [
    run("Hull, run 1", { favorite: 1, pick: 2, decision: "picked", current: true }),
    run("Hull, run 2", { candidates: 1, favorite: 1, pick: 1 }),
  ];
  await act(() => router.options.context.queryClient.invalidateQueries({ queryKey: ASSETS_KEY }));
  await waitFor(() =>
    expect(runLines(page)).toEqual([
      ["From set Hull, run 1 · 1 more candidate", "Picked: #2 · Agent's favorite: #1"],
      ["Hull, run 2", "1 candidate", "Agent's favorite: #1"],
    ]),
  );
});

test("error loading the versions: message with “Try again”", async () => {
  server([V1, V2], { failing: [`GET /assets/${HULL.id}/versions`] });
  const router = renderApp("/p/starfield/a/hull");
  const page = await main();
  await page.findByRole("heading", { name: "Hull", level: 1 });

  expect((await page.findByRole("alert")).textContent).toContain("Internal server error");
  expect(page.getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(router.state.location.pathname).toBe("/p/starfield/a/hull");
});

test("in game (ADR 0026): the rows per consumer, the name before the path once there are several; without a game no section", async () => {
  const inGame = {
    ...HULL,
    usage: { state: "in_game" as const, versions: [1, 2], modified: false },
  };
  const calls = server([V1, V2], {
    assets: [inGame, ANCHOR],
    usage: {
      [HULL.id]: [
        usageRow("assets/hull.png", { version: 2 }),
        usageRow("models/hull.png", { consumer: "desktop-game" }),
        usageRow("old/hull.png", { until: "2026-11-19T10:00:00.000Z" }),
      ],
    },
  });
  const { page } = await detail();
  const inGamePanel = within(await page.findByRole("region", { name: "In the game" }));
  await inGamePanel.findByText("desktop-game · models/hull.png");
  const lines = inGamePanel.getAllByRole("listitem").map((li) => li.textContent);
  expect(lines).toEqual([
    expect.stringMatching(/^default · assets\/hull\.pngv2 · since /),
    expect.stringMatching(/^default · old\/hull\.pngv1 · until 11\/19/),
    expect.stringMatching(/^desktop-game · models\/hull\.pngv1 · since /),
  ]);
  expect(routes(calls)).toContain(`GET /assets/${HULL.id}/usage`);
  cleanup();

  // Only `default`: the path alone.
  server([V1, V2], {
    assets: [inGame, ANCHOR],
    usage: { [HULL.id]: [usageRow("assets/hull.png", { version: 2 })] },
  });
  const single = await detail();
  const only = within(await single.page.findByRole("region", { name: "In the game" }));
  expect(await only.findByText("assets/hull.png")).toBeTruthy();
  expect(only.queryByText(/default/)).toBeNull();
  cleanup();

  // Never in the game: no section and no request.
  const never = server();
  const none = await detail();
  expect(none.page.queryByRole("region", { name: "In the game" })).toBeNull();
  expect(routes(never)).not.toContain(`GET /assets/${HULL.id}/usage`);
});

test("an asset with more versions than one page: the list follows nextCursor and shows all (S-05)", async () => {
  const many = Array.from({ length: 250 }, (_, i) => version(HULL.id, i + 1));
  const calls = server(many);
  const { page } = await detail();
  const versions = panel(page, "Versions");
  await waitFor(() => expect(versions.getAllByRole("listitem")).toHaveLength(250));
  const pages = calls.filter((c) => c.route === `GET /assets/${HULL.id}/versions`);
  expect(pages.map((c) => c.query.get("cursor"))).toEqual([null, "200"]);
}, 30_000);

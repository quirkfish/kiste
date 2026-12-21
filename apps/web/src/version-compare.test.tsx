import type { RenditionList, Version } from "@quirkfish/kiste-api";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  type Call,
  type FakeState,
  fakeServer,
  hit,
  project,
  refetchOnce,
  renderApp,
  version,
} from "./test-utils";

const SPACE = project("moonbase", { name: "Moonbase" });
const HULL = hit("moonbase", "Hull", { currentVersion: 3 });
const ALEX = { id: "u1", handle: "alex", name: "Alex", kind: "human" } as const;
const COMFY = { id: "u2", handle: "comfy-bot", name: "ComfyUI Bot", kind: "agent" } as const;

const png = (path: string, size = 2048) => [
  { path, sha256: path.padEnd(64, "0"), role: "main" as const, size, mime: "image/png" },
];
const V1 = version(HULL.id, 1, {
  note: "first sketch",
  creator: ALEX,
  createdBy: ALEX.id,
  createdAt: "2026-01-01T10:00:00.000Z",
  files: png("hull.png"),
  metadata: {
    auto: {
      image: { width: 512, height: 512, format: "png" },
      generator: { tool: "comfyui", prompt: "lowpoly spaceship hull", seed: 1, steps: 20 },
    },
  },
});
const V2 = version(HULL.id, 2, {
  note: "with texture",
  status: "approved",
  creator: COMFY,
  createdBy: COMFY.id,
  createdAt: "2026-01-02T10:00:00.000Z",
  files: png("hull-v2.png", 3 * 1024 * 1024),
  metadata: {
    auto: {
      image: { width: 1024, height: 768, format: "png" },
      generator: {
        tool: "comfyui",
        prompt: "lowpoly spaceship hull, orange paint",
        seed: 42,
        steps: 20,
      },
    },
  },
});
/** A version that is not an image: the slider is not possible then. */
const V3 = version(HULL.id, 3, {
  note: "as archive",
  creator: ALEX,
  createdBy: ALEX.id,
  createdAt: "2026-01-03T10:00:00.000Z",
  files: [
    { path: "hull.zip", sha256: "d".repeat(64), role: "main", size: 5000, mime: "application/zip" },
  ],
});

const server = (versions: Version[] = [V1, V2, V3], extra: Partial<FakeState> = {}) =>
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [HULL],
    versions: { [HULL.id]: versions },
    ...extra,
  });

/** The viewer's frame has no size in jsdom; here it measures 800 × 600. */
function mockFrame(width = 800, height = 600) {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(height);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    width,
    height,
    right: width,
    bottom: height,
    toJSON: () => ({}),
  });
}

beforeEach(() => {
  mockFrame();
  Element.prototype.setPointerCapture = vi.fn(); // jsdom does not have it
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, "setPointerCapture");
});

const COMPARE = "/p/moonbase/a/hull/compare";
const main = async () => within(await screen.findByRole("main"));
/**
 * Opens the compare page. With `compared` (default) it waits until both versions are loaded; without, until the header
 * is there (error and selection states).
 */
async function open(path: string, { compared = true } = {}) {
  const router = renderApp(path);
  const page = await main();
  await page.findByRole("heading", { name: "Compare versions of Hull", level: 1 });
  if (compared) await page.findByRole("region", { name: "Differences in metadata" });
  return { router, page };
}
const side = (page: ReturnType<typeof within>, name: string) =>
  within(page.getByRole("region", { name, exact: true }));
const routes = (calls: Call[]) => calls.map((c) => c.route);
const slider = (page: ReturnType<typeof within>, a = 1, b = 2) =>
  page.getByRole("slider", {
    name: `Comparison slider: version ${a} on the left, version ${b} on the right`,
  });
const now = (el: HTMLElement) => el.getAttribute("aria-valuenow");

test("version list: tick two versions, the link leads to the comparison (older on the left)", async () => {
  server();
  const router = renderApp("/p/moonbase/a/hull");
  const page = await main();
  const versions = within(await page.findByRole("region", { name: "Versions" }));
  const box = (number: number) =>
    versions.getByRole("checkbox", { name: `Select version ${number} for comparison` });

  // Without a selection only the hint, no link.
  expect(versions.getByText("Select two versions to compare them.")).toBeTruthy();
  expect(versions.queryByRole("link", { name: /^Compare versions/ })).toBeNull();

  // One selection is not enough.
  fireEvent.click(box(3));
  expect(versions.queryByRole("link", { name: /^Compare versions/ })).toBeNull();

  // Two: the link names them in ascending order, whatever order they were picked in.
  fireEvent.click(box(1));
  const link = versions.getByRole("link", { name: "Compare versions 1 and 3" });
  expect(link.getAttribute("href")).toBe(`${COMPARE}?a=1&b=3`);
  expect(versions.queryByText("Select two versions to compare them.")).toBeNull();

  // More than two is not possible: the others are disabled until a selection is taken back.
  expect((box(2) as HTMLInputElement).disabled).toBe(true);
  expect((box(1) as HTMLInputElement).disabled).toBe(false);
  fireEvent.click(box(3));
  expect((box(2) as HTMLInputElement).disabled).toBe(false);
  expect(versions.queryByRole("link", { name: /^Compare versions/ })).toBeNull();
  fireEvent.click(box(2));
  fireEvent.click(versions.getByRole("link", { name: "Compare versions 1 and 2" }));

  // The comparison opens at the address with both numbers.
  await screen.findByRole("heading", { name: "Compare versions of Hull", level: 1 });
  expect(router.state.location.pathname).toBe(COMPARE);
  expect(router.state.location.search).toEqual({ a: 1, b: 2 });
});

test("with only one version there is nothing to compare: no selection", async () => {
  server([V1]);
  renderApp("/p/moonbase/a/hull");
  const page = await main();
  const versions = within(await page.findByRole("region", { name: "Versions" }));
  expect(versions.queryByRole("checkbox")).toBeNull();
  expect(versions.queryByText("Select two versions to compare them.")).toBeNull();
});

test("comparison: both sides with number, date, creator and note, each with its version's viewer", async () => {
  const calls = server();
  const { page } = await open(`${COMPARE}?a=1&b=2`);

  expect(page.getByRole("link", { name: "Back to Hull" }).getAttribute("href")).toBe(
    "/p/moonbase/a/hull",
  );
  const first = side(page, "Version 1");
  expect(first.getByText("Alex")).toBeTruthy();
  expect(first.getByText("(person)")).toBeTruthy();
  expect(first.getByText("first sketch")).toBeTruthy();
  expect(first.getByText("Draft")).toBeTruthy();
  expect(document.querySelector("time[datetime='2026-01-01T10:00:00.000Z']")?.textContent).toMatch(
    /2026/,
  );
  const second = side(page, "Version 2");
  expect(second.getByText("ComfyUI Bot")).toBeTruthy();
  expect(second.getByText("(agent)")).toBeTruthy();
  expect(second.getByText("with texture")).toBeTruthy();
  expect(second.getByText("Approved")).toBeTruthy();
  // The asset's current version is 3: neither 1 nor 2 carries the mark.
  expect(page.queryByText("Current")).toBeNull();

  // Each side has the image viewer, as on the detail page, for its file and with a unique name.
  const left = await first.findByRole("application", { name: "Image view: Hull (version 1)" });
  expect(within(left).getByRole("img", { name: "Hull (version 1)" }).getAttribute("src")).toBe(
    `/api/v1/assets/${HULL.id}/versions/1/files/hull.png`,
  );
  const right = await second.findByRole("application", { name: "Image view: Hull (version 2)" });
  expect(within(right).getByRole("img", { name: "Hull (version 2)" }).getAttribute("src")).toBe(
    `/api/v1/assets/${HULL.id}/versions/2/files/hull-v2.png`,
  );
  expect(first.getByText("512 × 512 px")).toBeTruthy();
  expect(second.getByText("1,024 × 768 px")).toBeTruthy();

  // Only the two versions are loaded, not the list of all with their metadata.
  expect(routes(calls)).toContain(`GET /assets/${HULL.id}/versions/1`);
  expect(routes(calls)).toContain(`GET /assets/${HULL.id}/versions/2`);
  expect(routes(calls)).not.toContain(`GET /assets/${HULL.id}/versions`);
  expect(routes(calls)).not.toContain(`GET /assets/${HULL.id}/versions/3`);
});

test("comparison from the detail page: the versions come from the fresh list, without further requests", async () => {
  const calls = server();
  const router = renderApp("/p/moonbase/a/hull");
  const page = await main();
  const versions = within(await page.findByRole("region", { name: "Versions" }));
  fireEvent.click(versions.getByRole("checkbox", { name: "Select version 1 for comparison" }));
  fireEvent.click(versions.getByRole("checkbox", { name: "Select version 2 for comparison" }));
  fireEvent.click(versions.getByRole("link", { name: "Compare versions 1 and 2" }));

  const first = await screen.findByRole("region", { name: "Version 1" });
  expect(within(first).getByText("first sketch")).toBeTruthy();
  expect(await screen.findByRole("region", { name: "Differences in metadata" })).toBeTruthy();
  expect(router.state.location.search).toEqual({ a: 1, b: 2 });
  // The list came once, from the detail page; nobody asks for the versions for the comparison.
  expect(routes(calls).filter((r) => /\/versions(\/\d+)?$/.test(r))).toEqual([
    `GET /assets/${HULL.id}/versions`,
  ]);
});

test("list no longer fresh: the comparison shows the cached version and refetches it in the background", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const calls = server();
    renderApp("/p/moonbase/a/hull");
    const page = await main();
    const versions = within(await page.findByRole("region", { name: "Versions" }));
    fireEvent.click(versions.getByRole("checkbox", { name: "Select version 1 for comparison" }));
    fireEvent.click(versions.getByRole("checkbox", { name: "Select version 2 for comparison" }));
    vi.setSystemTime(Date.now() + 60_000);
    fireEvent.click(versions.getByRole("link", { name: "Compare versions 1 and 2" }));

    expect(await screen.findByRole("region", { name: "Version 1" })).toBeTruthy();
    await waitFor(() => expect(routes(calls)).toContain(`GET /assets/${HULL.id}/versions/1`));
    expect(routes(calls)).toContain(`GET /assets/${HULL.id}/versions/2`);
  } finally {
    vi.useRealTimers();
  }
});

test("differences in the metadata: only rows with a difference, prompt first", async () => {
  server();
  const { page } = await open(`${COMPARE}?a=1&b=2`);
  const diff = within(page.getByRole("region", { name: "Differences in metadata" }));

  expect(diff.getByRole("columnheader", { name: "Version 1" })).toBeTruthy();
  expect(diff.getByRole("columnheader", { name: "Version 2" })).toBeTruthy();
  const rows = diff
    .getAllByRole("row")
    .slice(1) // header row
    .map((row) => [...row.querySelectorAll("th, td")].map((cell) => cell.textContent));
  expect(rows).toEqual([
    ["Prompt", "lowpoly spaceship hull", "lowpoly spaceship hull, orange paint"],
    ["Size", "2 KB", "3 MB"],
    ["Dimensions", "512 × 512 px", "1,024 × 768 px"],
    ["Seed", "1", "42"],
  ]);
  // Equal values (format, tool, steps) are missing.
  for (const same of ["Format", "Tool", "Steps"]) expect(diff.queryByText(same)).toBeNull();
});

test("same metadata: a hint instead of an empty table; a value on one side only shows a dash", async () => {
  const twin = version(HULL.id, 2, { ...V1, id: "twin", number: 2 });
  server([V1, twin, V3]);
  const { page, router } = await open(`${COMPARE}?a=1&b=2`);
  expect(page.getByText("The metadata of both versions is identical.")).toBeTruthy();
  expect(page.queryByRole("table")).toBeNull();

  router.history.push(`${COMPARE}?a=1&b=3`);
  // With other versions the table is rebuilt: the element from before is gone, so look it up anew every time.
  const seed = await waitFor(() =>
    within(page.getByRole("region", { name: "Differences in metadata" })).getByRole("row", {
      name: /^Seed/,
    }),
  );
  // Version 3 has no seed: a dash for the eyes, "not available" for screen readers.
  expect(
    within(seed)
      .getAllByRole("cell")
      .map((cell) => cell.textContent),
  ).toEqual(["1", "–not available"]);
});

test("long values are truncated and can be expanded; everything appears only as text", async () => {
  const long = `${"orange paint, ".repeat(30)}<img src=x onerror="alert(1)"> end of prompt`;
  const wordy = version(HULL.id, 2, {
    ...V2,
    metadata: { auto: { generator: { tool: "comfyui", prompt: long } } },
  });
  server([V1, wordy, V3]);
  const { page } = await open(`${COMPARE}?a=1&b=2`);
  const diff = within(page.getByRole("region", { name: "Differences in metadata" }));
  const prompt = diff.getByRole("row", { name: /Prompt/ });
  const cell = () => within(prompt).getAllByRole("cell")[1] as HTMLElement;

  expect(cell().textContent?.endsWith("…")).toBe(true);
  expect(cell().textContent).not.toContain("end of prompt");
  const toggle = within(prompt).getByRole("button", { name: "Show all (Prompt)" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");

  fireEvent.click(toggle);
  expect(cell().textContent).toBe(long);
  expect(
    within(prompt)
      .getByRole("button", { name: "Show less (Prompt)" })
      .getAttribute("aria-expanded"),
  ).toBe("true");
  // The prompt with markup is shown as text; no element is created.
  expect(cell().querySelector("img")).toBeNull();

  fireEvent.click(within(prompt).getByRole("button", { name: "Show less (Prompt)" }));
  expect(cell().textContent?.endsWith("…")).toBe(true);
  // Short values need no toggle.
  expect(within(diff.getByRole("row", { name: /^Size/ })).queryByRole("button")).toBeNull();
});

test("invalid address: asks for a selection without loading anything", async () => {
  const calls = server();
  const { page, router } = await open(COMPARE, { compared: false });
  const asksForChoice = () => page.getByText("Choose two versions to compare");
  expect(asksForChoice()).toBeTruthy();
  expect(
    page.getByText("Select two different versions in the version list of the asset."),
  ).toBeTruthy();

  // Only one version, the same version twice, nonsense: the same everywhere, no crash.
  for (const search of ["?a=1", "?b=2", "?a=2&b=2", "?a=abc&b=2", "?a=0&b=-1", "?a=1&b=1.5"]) {
    router.history.push(`${COMPARE}${search}`);
    await waitFor(() => expect(router.state.location.href).toBe(`${COMPARE}${search}`));
    expect(asksForChoice(), search).toBeTruthy();
    expect(page.queryByRole("region", { name: "Version 1" })).toBeNull();
  }
  expect(routes(calls).filter((r) => /\/versions/.test(r))).toEqual([]);
  // The way back to the detail page remains.
  expect(page.getByRole("link", { name: "Back to Hull" })).toBeTruthy();
});

test("without a selection, Choose versions leads to the detail page's version list", async () => {
  server();
  const { page, router } = await open(`${COMPARE}?a=1`, { compared: false });

  const link = page.getByRole("link", { name: "Choose versions" });
  expect(link.getAttribute("href")).toBe("/p/moonbase/a/hull");
  fireEvent.click(link);
  expect(await page.findByRole("region", { name: "Versions" })).toBeTruthy();
  expect(router.state.location.pathname).toBe("/p/moonbase/a/hull");
});

test("unknown version: a hint with the number; other errors: a message with Try again", async () => {
  const calls = server();
  const { page, router } = await open(`${COMPARE}?a=1&b=9`, { compared: false });
  await page.findByText("Version 9 does not exist");
  expect(page.queryByRole("region", { name: "Version 1" })).toBeNull();

  router.history.push(`${COMPARE}?a=8&b=2`);
  await page.findByText("Version 8 does not exist");
  expect(routes(calls)).toContain(`GET /assets/${HULL.id}/versions/9`);

  cleanup();
  server([V1, V2, V3], { failing: [`GET /assets/${HULL.id}/versions/2`] });
  const again = await open(`${COMPARE}?a=1&b=2`, { compared: false });
  expect(
    within(await again.page.findByRole("alert")).getByText("Internal server error"),
  ).toBeTruthy();
  expect(again.page.getByRole("button", { name: "Try again" })).toBeTruthy();
});

test("if only refreshing the versions fails, the comparison stays with the last state", async () => {
  const failing: string[] = [];
  server([V1, V2, V3], { failing });
  const { router, page } = await open(`${COMPARE}?a=1&b=2`);

  failing.push(`GET /assets/${HULL.id}/versions/1`, `GET /assets/${HULL.id}/versions/2`);
  const queryClient = router.options.context.queryClient;
  await refetchOnce(queryClient);

  const failed = queryClient.getQueryCache().findAll({
    predicate: (query) => query.state.status === "error",
  });
  expect(failed).toHaveLength(2); // both versions failed, their data still there
  expect(page.queryByRole("alert")).toBeNull();
  expect(side(page, "Version 1").getByText("first sketch")).toBeTruthy();
  expect(side(page, "Version 2").getByText("with texture")).toBeTruthy();
  expect(page.getByRole("region", { name: "Differences in metadata" })).toBeTruthy();
});

test("unknown asset: 404 page", async () => {
  server();
  renderApp("/p/moonbase/a/nope/compare?a=1&b=2");
  expect(await screen.findByRole("heading", { name: "Page not found" })).toBeTruthy();
});

test("no image on one side: no slider, the other side keeps showing its viewer", async () => {
  server();
  const { page } = await open(`${COMPARE}?a=1&b=3`);

  expect(page.queryByRole("radio", { name: "Slider" })).toBeNull();
  expect(await side(page, "Version 1").findByRole("application")).toBeTruthy();
  // Version 3 is an archive: file info with download, as on the detail page.
  const archive = side(page, "Version 3");
  expect(archive.getByText("No preview for this file type yet.")).toBeTruthy();
  expect(archive.getByRole("link", { name: "Download" }).getAttribute("href")).toBe(
    `/api/v1/assets/${HULL.id}/versions/3/files/hull.zip`,
  );
  // The differences are still there: size and format.
  const diff = within(page.getByRole("region", { name: "Differences in metadata" }));
  expect(diff.getByText("application/zip")).toBeTruthy();
});

test("slider: switch the view; both images on top of each other, the sides keep their details", async () => {
  server();
  const { page } = await open(`${COMPARE}?a=1&b=2`);
  const sideBySide = page.getByRole("radio", { name: "Side by side" });
  const sliderMode = page.getByRole("radio", { name: "Slider" });
  expect(sideBySide.getAttribute("aria-checked")).toBe("true");
  expect(sliderMode.getAttribute("aria-checked")).toBe("false");
  await side(page, "Version 1").findByRole("application");

  fireEvent.click(sliderMode);
  expect(sliderMode.getAttribute("aria-checked")).toBe("true");
  expect(sideBySide.getAttribute("aria-checked")).toBe("false");
  // One shared frame instead of two viewers; the version details stay.
  const stage = await page.findByRole("application", {
    name: "Image comparison: Hull (version 1) and Hull (version 2)",
  });
  expect(page.getAllByRole("application")).toHaveLength(1);
  expect(page.getByRole("region", { name: "Image comparison" })).toBeTruthy();
  expect(side(page, "Version 1").getByText("first sketch")).toBeTruthy();
  expect(side(page, "Version 2").getByText("with texture")).toBeTruthy();
  expect(within(stage).getByRole("img", { name: "Hull (version 1)" })).toBeTruthy();
  expect(within(stage).getByRole("img", { name: "Hull (version 2)" })).toBeTruthy();
  // The metadata table exists in both views.
  expect(page.getByRole("region", { name: "Differences in metadata" })).toBeTruthy();

  fireEvent.click(sideBySide);
  expect(
    await side(page, "Version 2").findByRole("application", { name: /Image view/ }),
  ).toBeTruthy();
  expect(page.queryByRole("slider")).toBeNull();
});

/** The image layers in the comparison frame: for each image the layer it lies on (size and position). */
const layers = (page: ReturnType<typeof within>) =>
  ["Hull (version 1)", "Hull (version 2)"].map((name) => {
    const img = page.getByRole("img", { name });
    const canvas = img.parentElement as HTMLElement;
    const clip = (canvas.parentElement as HTMLElement).style.clipPath;
    const { width, height, transform } = canvas.style;
    return { img, width, height, transform, clip };
  });

test("slider: same display size for images of different sizes, each shows only its side", async () => {
  server();
  const { page } = await open(`${COMPARE}?a=1&b=2`);
  fireEvent.click(page.getByRole("radio", { name: "Slider" }));
  await page.findByRole("slider");

  // 512 × 512 and 1024 × 768: both lie on the layer both fit into (1024 × 768), fitted into the 800 × 600 frame.
  const [first, second] = layers(page);
  expect(first).toMatchObject({ width: "1024px", height: "768px" });
  expect(second).toMatchObject({ width: "1024px", height: "768px" });
  expect(first?.transform).toBe(second?.transform);
  expect(first?.transform).toContain("scale(0.78125)");
  // Both keep their aspect ratio (the square one gets margins) instead of being distorted.
  expect(first?.img.className).toContain("object-contain");
  expect(second?.img.className).toContain("object-contain");
  // In the middle of the image (it fills the 800 px frame): the first version on the left, the second on the right.
  expect(first?.clip).toBe("inset(0 400px 0 0)");
  expect(second?.clip).toBe("inset(0 0 0 400px)");

  // Zoom and position apply to both together.
  fireEvent.click(page.getByRole("button", { name: "Actual size (1:1)" }));
  const [zoomedFirst, zoomedSecond] = layers(page);
  expect(zoomedFirst?.transform).toBe(zoomedSecond?.transform);
  expect(zoomedFirst?.transform).toContain("scale(1)");
});

test("slider by keyboard: arrows, Page Up/Down, Home and End; values are in ARIA", async () => {
  server();
  const { page } = await open(`${COMPARE}?a=1&b=2`);
  fireEvent.click(page.getByRole("radio", { name: "Slider" }));
  const handle = slider(page);

  expect(handle.getAttribute("aria-orientation")).toBe("horizontal");
  expect(handle.getAttribute("aria-valuemin")).toBe("0");
  expect(handle.getAttribute("aria-valuemax")).toBe("100");
  expect(now(handle)).toBe("50");
  expect(handle.getAttribute("aria-valuetext")).toBe("50% version 1, 50% version 2");
  expect(handle.tabIndex).toBe(0);

  const press = (key: string) => fireEvent.keyDown(handle, { key });
  press("ArrowRight");
  expect(now(handle)).toBe("51");
  press("ArrowLeft");
  press("ArrowLeft");
  expect(now(handle)).toBe("49");
  press("PageUp");
  expect(now(handle)).toBe("59");
  press("PageDown");
  press("PageDown");
  expect(now(handle)).toBe("39");
  press("End");
  expect(now(handle)).toBe("100");
  press("ArrowRight"); // stays at the edge
  expect(now(handle)).toBe("100");
  expect(handle.getAttribute("aria-valuetext")).toBe("100% version 1, 0% version 2");
  press("Home");
  expect(now(handle)).toBe("0");

  // The images follow: at the far left only the second version is visible.
  const [first, second] = layers(page);
  expect(first?.clip).toBe("inset(0 800px 0 0)");
  expect(second?.clip).toBe("inset(0 0 0 0px)");

  // Other keys move nothing and are not swallowed; Ctrl/Cmd belong to the browser.
  expect(fireEvent.keyDown(handle, { key: "Tab" })).toBe(true);
  expect(fireEvent.keyDown(handle, { key: "ArrowRight", ctrlKey: true })).toBe(true);
  expect(now(handle)).toBe("0");
  expect(fireEvent.keyDown(handle, { key: "ArrowRight" })).toBe(false); // handled: no page scrolling
});

test("slider by mouse and finger: dragging moves the line, not the image", async () => {
  server();
  const { page } = await open(`${COMPARE}?a=1&b=2`);
  fireEvent.click(page.getByRole("radio", { name: "Slider" }));
  const handle = slider(page);
  // Zoom in so the image overflows and could be moved.
  fireEvent.click(page.getByRole("button", { name: "Actual size (1:1)" }));
  const before = layers(page)[0]?.transform;

  const pointer = (
    type: "pointerDown" | "pointerMove" | "pointerUp",
    clientX: number,
    pointerType = "mouse",
  ) => fireEvent[type](handle, { pointerId: 1, pointerType, button: 0, clientX, clientY: 300 });

  // Mouse: grab a little next to the line (410 instead of 400); it does not jump but moves along with the pointer.
  pointer("pointerDown", 410);
  expect(now(handle)).toBe("50");
  pointer("pointerMove", 610);
  expect(now(handle)).toBe("75");
  pointer("pointerMove", 100000); // far beyond the edge
  expect(now(handle)).toBe("100");
  pointer("pointerUp", 0);
  pointer("pointerMove", 200); // after releasing nothing happens
  expect(now(handle)).toBe("100");

  // Finger: the same.
  pointer("pointerDown", 800, "touch");
  pointer("pointerMove", 200, "touch");
  expect(now(handle)).toBe("25");
  pointer("pointerUp", 0, "touch");

  // The right mouse button does not grab.
  fireEvent.pointerDown(handle, { pointerId: 2, pointerType: "mouse", button: 2, clientX: 200 });
  fireEvent.pointerMove(handle, { pointerId: 2, pointerType: "mouse", clientX: 700 });
  expect(now(handle)).toBe("25");

  // The image stayed where it was.
  expect(layers(page)[0]?.transform).toBe(before);
  // The handle has a large hit area; horizontal swipes belong to it, vertical ones scroll the page.
  expect(handle.className).toContain("touch-pan-y");
  expect(handle.className).not.toContain("touch-none");
});

/** Two portrait images: on the 300 × 600 layer they lie in the 800 × 600 frame at pixels 250 to 550. */
const portraitPair = () => {
  const portrait = (v: Version, width: number, height: number) =>
    version(HULL.id, v.number, { ...v, metadata: { auto: { image: { width, height } } } });
  return [portrait(V1, 300, 600), portrait(V2, 150, 300), V3];
};
/** Where the line is in the frame (pixels from the left). */
const lineAt = (handle: HTMLElement) => Number.parseFloat(handle.style.left);

test("slider: the line only travels over the image, not over the frame's empty margin", async () => {
  server(portraitPair());
  const { page } = await open(`${COMPARE}?a=1&b=2`);
  fireEvent.click(page.getByRole("radio", { name: "Slider" }));
  const handle = await page.findByRole("slider");
  const clips = () => layers(page).map((layer) => layer.clip);

  // Middle: pixel 400 (middle of the image). Home and End are the image's edges, not the frame's.
  expect(lineAt(handle)).toBe(400);
  fireEvent.keyDown(handle, { key: "Home" });
  expect(lineAt(handle)).toBe(250);
  expect(clips()).toEqual(["inset(0 550px 0 0)", "inset(0 0 0 250px)"]);
  fireEvent.keyDown(handle, { key: "End" });
  expect(lineAt(handle)).toBe(550);
  expect(clips()).toEqual(["inset(0 250px 0 0)", "inset(0 0 0 550px)"]);

  // Every key press moves the line and changes what is visible: no dead stretch from edge to edge.
  fireEvent.keyDown(handle, { key: "Home" });
  const lines = [lineAt(handle)];
  const seen = [clips()[0]];
  for (let i = 0; i < 10; i++) {
    fireEvent.keyDown(handle, { key: "PageUp" });
    lines.push(lineAt(handle));
    seen.push(clips()[0]);
  }
  expect(lines).toEqual([250, 280, 310, 340, 370, 400, 430, 460, 490, 520, 550]);
  expect(new Set(seen).size).toBe(11);
  fireEvent.keyDown(handle, { key: "Home" });
  fireEvent.keyDown(handle, { key: "ArrowRight" });
  expect(lineAt(handle)).toBe(253); // 1 % of 300 pixels

  // The labels sit at the image's top corners, not the frame's.
  const [first, second] = [
    page.getByText("Version 1", { selector: "span[aria-hidden]" }),
    page.getByText("Version 2", { selector: "span[aria-hidden]" }),
  ];
  expect(first.style.left).toBe("258px"); // 250 + 8
  expect(second.style.left).toBe("542px"); // 550 - 8, shifted left by its width
  expect(second.className).toContain("-translate-x-full");
});

test("slider by mouse: the pointer in the margin next to the image puts the line at its edge", async () => {
  server(portraitPair());
  const { page } = await open(`${COMPARE}?a=1&b=2`);
  fireEvent.click(page.getByRole("radio", { name: "Slider" }));
  const handle = await page.findByRole("slider");
  const pointer = (type: "pointerDown" | "pointerMove" | "pointerUp", clientX: number) =>
    fireEvent[type](handle, {
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      clientX,
      clientY: 300,
    });

  pointer("pointerDown", 400); // right on the line
  pointer("pointerMove", 475); // three quarters of the image: 250 + 0.75 × 300 = 475
  expect(now(handle)).toBe("75");
  expect(lineAt(handle)).toBe(475);
  pointer("pointerMove", 100); // in the margin left of the image
  expect(now(handle)).toBe("0");
  expect(lineAt(handle)).toBe(250);
  pointer("pointerMove", 790); // in the margin on the right
  expect(now(handle)).toBe("100");
  expect(lineAt(handle)).toBe(550);
  pointer("pointerUp", 790);

  // Grabbed next to the line (10 px to its right): it does not jump but follows the pointer's path.
  pointer("pointerDown", 560);
  pointer("pointerMove", 500);
  expect(lineAt(handle)).toBe(490);
  expect(now(handle)).toBe("80");
  pointer("pointerUp", 500);
});

test("slider: when zoomed beyond the frame, the line stays in the frame and follows it", async () => {
  server(portraitPair());
  const { page } = await open(`${COMPARE}?a=1&b=2`);
  fireEvent.click(page.getByRole("radio", { name: "Slider" }));
  const handle = await page.findByRole("slider");
  for (let i = 0; i < 5; i++) fireEvent.click(page.getByRole("button", { name: "Zoom in" })); // 300 px -> 916 px wide
  fireEvent.keyDown(handle, { key: "Home" });
  expect(lineAt(handle)).toBe(0);
  fireEvent.keyDown(handle, { key: "End" });
  expect(Math.abs(lineAt(handle) - 800)).toBeLessThan(1); // half a pixel of rounding, see `visibleRect`
  fireEvent.keyDown(handle, { key: "Home" });
  fireEvent.keyDown(handle, { key: "PageUp" });
  expect(lineAt(handle)).toBeCloseTo(80, 0);
});

test("arrow keys on the slider do not move the image; on the frame they do", async () => {
  server();
  const { page } = await open(`${COMPARE}?a=1&b=2`);
  fireEvent.click(page.getByRole("radio", { name: "Slider" }));
  const handle = slider(page);
  const stage = page.getByRole("application");
  fireEvent.click(page.getByRole("button", { name: "Actual size (1:1)" }));
  const before = layers(page)[0]?.transform;

  fireEvent.keyDown(handle, { key: "ArrowRight" });
  expect(now(handle)).toBe("51");
  expect(layers(page)[0]?.transform).toBe(before);

  // On the frame the arrows move the image as in the viewer; the slider stays.
  fireEvent.keyDown(stage, { key: "ArrowRight" });
  expect(layers(page)[0]?.transform).not.toBe(before);
  expect(now(handle)).toBe("51");
  // Zoom keys also work with focus on the slider (they bubble up to the frame).
  fireEvent.keyDown(handle, { key: "0" });
  expect(layers(page)[0]?.transform).toContain("scale(0.78125)");
});

test("slider: first the thumbnails of both versions, the originals only afterwards", async () => {
  const thumb = (sha: string): RenditionList => ({
    status: "done",
    items: [
      { kind: "thumb-1024", sha256: sha, source: "generated", size: 900, mime: "image/webp" },
    ],
  });
  const T1 = "1".repeat(64);
  const T2 = "2".repeat(64);
  server([V1, V2, V3], {
    renditions: { [`${HULL.id}/1`]: thumb(T1), [`${HULL.id}/2`]: thumb(T2) },
  });
  const { page } = await open(`${COMPARE}?a=1&b=2`);
  fireEvent.click(page.getByRole("radio", { name: "Slider" }));
  await page.findByRole("slider");
  const sources = () =>
    [...document.querySelectorAll("main img")].map((i) => i.getAttribute("src"));
  // First only the previews of both versions; the originals are not loading yet.
  await waitFor(() => expect(sources()).toContain(`/api/v1/blobs/${T1}`));
  expect(sources()).toContain(`/api/v1/blobs/${T2}`);
  expect(sources().filter((s) => s?.includes("/files/"))).toEqual([]);

  // Once the previews are there, the originals follow.
  for (const preview of document.querySelectorAll<HTMLImageElement>("main img")) {
    fireEvent.load(preview);
  }
  await waitFor(() =>
    expect(sources().filter((s) => s?.includes("/files/"))).toEqual([
      `/api/v1/assets/${HULL.id}/versions/1/files/hull.png`,
      `/api/v1/assets/${HULL.id}/versions/2/files/hull-v2.png`,
    ]),
  );
});

test("an image load error in the comparison names which version it is", async () => {
  server();
  const { page } = await open(`${COMPARE}?a=1&b=2`);
  fireEvent.click(page.getByRole("radio", { name: "Slider" }));
  await page.findByRole("slider");

  fireEvent.error(page.getByRole("img", { name: "Hull (version 2)" }));
  expect((await page.findByRole("alert")).textContent).toBe(
    "Hull (version 2): The image could not be displayed.",
  );
  // The other image and the slider stay usable.
  expect(page.getByRole("img", { name: "Hull (version 1)" })).toBeTruthy();
  fireEvent.keyDown(slider(page), { key: "ArrowLeft" });
  expect(now(slider(page))).toBe("49");
});

test("changing the versions in the address starts over: new data, view back to side by side", async () => {
  server([V1, V2, version(HULL.id, 3, { ...V2, id: "v3png", number: 3, note: "third" })]);
  const { page, router } = await open(`${COMPARE}?a=1&b=2`);
  fireEvent.click(page.getByRole("radio", { name: "Slider" }));
  await page.findByRole("slider");

  router.history.push(`${COMPARE}?a=2&b=3`);
  await page.findByText("third");
  expect(page.queryByRole("region", { name: "Version 1" })).toBeNull();
  expect(page.getByRole("radio", { name: "Side by side" }).getAttribute("aria-checked")).toBe(
    "true",
  );
  expect(await side(page, "Version 3").findByRole("application")).toBeTruthy();
});

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { pickViewer, Viewer } from "@/components/asset-detail/viewer";
import { hit, version } from "./test-utils";

// A failing import cannot be reproduced here (vitest wraps the error in its own message). Instead, until
// `chunk.available` holds, the viewer throws the message Chrome gives for a missing chunk; the boundary around the
// viewer catches both the same way and recognises it as a chunk error.
const chunk = vi.hoisted(() => ({ available: false }));
vi.mock("@/components/asset-detail/viewers/image-viewer", () => ({
  default: () => {
    if (!chunk.available) {
      throw new TypeError("Failed to fetch dynamically imported module: /assets/image-viewer.js");
    }
    return <p>image viewer</p>;
  },
}));

afterEach(() => {
  cleanup();
  chunk.available = false;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const asset = hit("moonbase", "Hull");
const png = version(asset.id, 1, {
  files: [
    { path: "hull.png", sha256: "a".repeat(64), role: "main", size: 2048, mime: "image/png" },
  ],
});

test("if a viewer's chunk is missing, the file info offers “Try again”: a new load attempt, then the viewer", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  render(<Viewer asset={asset} version={png} />);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "The preview could not be shown",
  );
  expect(screen.getByRole("link", { name: "Download" })).toBeTruthy();
  // `lazy` remembers a failure; a new attempt needs a new component.
  const failed = pickViewer({ asset, version: png });

  // Still missing: the attempt fails again, file info and button stay.
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(pickViewer({ asset, version: png })).not.toBe(failed);

  // Now it is there: the viewer appears, notice and button disappear.
  chunk.available = true;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("image viewer")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Reload page" })).toBeNull();
});

test("a missing chunk also offers “Reload page”: the browser may keep the failed import, then only a reload helps", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const reload = vi.fn();
  vi.stubGlobal("location", { ...window.location, reload });
  render(<Viewer asset={asset} version={png} />);
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Reload page" }));
  expect(reload).toHaveBeenCalledTimes(1);
});

test("switching to another asset with the same version number starts the viewer afresh", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const view = render(<Viewer asset={asset} version={png} />);
  expect(await screen.findByRole("alert")).toBeTruthy();

  // Another asset, also version 1: the boundary's error state belonged to the previous one and is dropped.
  chunk.available = true;
  const other = hit("moonbase", "Deck");
  view.rerender(<Viewer asset={other} version={version(other.id, 1, { files: png.files })} />);
  expect(await screen.findByText("image viewer")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("without a failure the viewer shows neither a notice nor “Try again”", async () => {
  chunk.available = true;
  render(<Viewer asset={asset} version={png} />);
  expect(await screen.findByText("image viewer")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Reload page" })).toBeNull();
});

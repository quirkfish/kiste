import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { pickViewer, Viewer } from "@/components/asset-detail/viewer";
import FileInfoViewer from "@/components/asset-detail/viewers/file-info-viewer";
import { hit, version } from "./test-utils";

// The image viewer is a stand-in here that fails during rendering on demand.
const imageViewer = vi.hoisted(() => ({ throws: false }));
vi.mock("@/components/asset-detail/viewers/image-viewer", () => ({
  default: () => {
    if (imageViewer.throws) throw new Error("boom");
    return <p>image viewer</p>;
  },
}));
vi.mock("@/components/asset-detail/viewers/model-viewer", () => ({
  default: () => <p>model viewer</p>,
}));
vi.mock("@/components/asset-detail/viewers/text-viewer", () => ({
  default: () => <p>text viewer</p>,
}));

afterEach(() => {
  cleanup();
  imageViewer.throws = false;
  vi.restoreAllMocks();
});

const ASSET = hit("moonbase", "Hull");
const file = (mime: string, path = "hull.bin") => ({
  path,
  sha256: "a".repeat(64),
  role: "main" as const,
  size: 4096,
  mime,
});
const withFile = (mime: string, number = 1, path?: string) =>
  version(ASSET.id, number, { files: [file(mime, path)] });

test("pickViewer: images go to the image viewer, models to the 3D viewer, text to the text viewer, everything else to the file info", () => {
  const picked = (
    mime: string,
    type: "image" | "model" | "text" | "other" = "image",
    path?: string,
  ) => pickViewer({ asset: { ...ASSET, type }, version: withFile(mime, 1, path) });
  const imageViewerComponent = picked("image/png");
  expect(imageViewerComponent).not.toBe(FileInfoViewer);
  // The file type decides, not the asset's type label.
  expect(picked("image/svg+xml", "other")).toBe(imageViewerComponent);
  expect(picked("image/webp")).toBe(imageViewerComponent);
  // MIME parameters do not change the type.
  expect(picked("image/png; charset=binary")).toBe(imageViewerComponent);
  expect(picked("image/svg+xml;charset=utf-8", "other")).toBe(imageViewerComponent);
  expect(picked("image/tiff")).toBe(FileInfoViewer);
  expect(picked("application/zip")).toBe(FileInfoViewer);

  // glTF by MIME type (also with parameters) or extension; other model formats too, because the 3D viewer looks for
  // the `preview-glb` rendition there and otherwise falls back to the file info itself.
  const modelViewerComponent = picked("model/gltf-binary", "other");
  expect(modelViewerComponent).not.toBe(FileInfoViewer);
  expect(modelViewerComponent).not.toBe(imageViewerComponent);
  expect(picked("model/gltf+json; charset=utf-8", "other")).toBe(modelViewerComponent);
  expect(picked("application/octet-stream", "other", "hull.glb")).toBe(modelViewerComponent);
  expect(picked("application/x-blender", "other", "ship.blend")).toBe(modelViewerComponent);
  expect(picked("application/octet-stream", "model", "ship.max")).toBe(modelViewerComponent);
  expect(picked("application/octet-stream", "other", "ship.max")).toBe(FileInfoViewer);

  // Text by MIME type or extension; for `.tscn`, `.gd` or `.yaml` the server often only has a generic type.
  const textViewerComponent = picked("text/plain", "text", "notes.txt");
  expect(textViewerComponent).not.toBe(FileInfoViewer);
  expect(textViewerComponent).not.toBe(imageViewerComponent);
  expect(textViewerComponent).not.toBe(modelViewerComponent);
  expect(picked("application/octet-stream", "other", "level.tscn")).toBe(textViewerComponent);
  expect(picked("application/octet-stream", "other", "player.gd")).toBe(textViewerComponent);
  expect(picked("text/markdown; charset=utf-8", "other", "notes.md")).toBe(textViewerComponent);
  expect(picked("application/json", "other", "data")).toBe(textViewerComponent);
  // An asset someone set to “Text” also gets the text viewer (it checks for binary data on load).
  expect(picked("application/octet-stream", "text", "log.dat")).toBe(textViewerComponent);
  expect(picked("application/octet-stream", "other", "log.dat")).toBe(FileInfoViewer);
  expect(picked("application/zip", "other", "pack.zip")).toBe(FileInfoViewer);
  // Image and model take precedence: SVG and glTF are text too, but their own viewer is the better one.
  expect(picked("image/svg+xml", "text", "logo.svg")).toBe(imageViewerComponent);
  expect(picked("text/plain", "text", "hull.glb")).toBe(modelViewerComponent);
});

test("shows the chosen viewer once it has loaded", async () => {
  render(<Viewer asset={ASSET} version={withFile("image/png")} />);
  expect(await screen.findByText("image viewer")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("if a viewer throws while rendering, the rest of the page stays and the file info with download appears", async () => {
  // React logs caught errors to the console; that is intended here but should not clutter the test output.
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  imageViewer.throws = true;
  render(
    <>
      <h1>Hull</h1>
      <Viewer asset={ASSET} version={withFile("image/png", 2, "hull-v2.png")} />
    </>,
  );

  expect((await screen.findByRole("alert")).textContent).toBe(
    "The preview could not be shown. File info and download are still available.",
  );
  expect(screen.getByRole("heading", { name: "Hull" })).toBeTruthy(); // the page around the viewer survives
  expect(screen.getByRole("link", { name: "Download" }).getAttribute("href")).toBe(
    `/api/v1/assets/${ASSET.id}/versions/2/files/hull-v2.png`,
  );
  expect(screen.getByText("hull-v2.png")).toBeTruthy();
  expect(screen.queryByText("image viewer")).toBeNull();
  // A render error would be the same on the next attempt: no “Try again” (only for a chunk that did not arrive).
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  // The failure notice must not contradict itself with “no preview yet”: there is a viewer, it just failed.
  expect(screen.queryByText("No preview for this file type yet.")).toBeNull();
  expect(log).toHaveBeenCalled();
});

test("another version retries the viewer", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  imageViewer.throws = true;
  const { rerender } = render(<Viewer asset={ASSET} version={withFile("image/png", 1)} />);
  await screen.findByRole("alert");

  imageViewer.throws = false;
  rerender(<Viewer asset={ASSET} version={withFile("image/png", 2)} />);
  expect(await screen.findByText("image viewer")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("without a viewer for the type there is no notice, only the file info", async () => {
  render(<Viewer asset={ASSET} version={withFile("application/zip", 1, "hull.zip")} />);
  expect(await screen.findByRole("link", { name: "Download" })).toBeTruthy();
  expect(screen.getByText("No preview for this file type yet.")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

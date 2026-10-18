import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { pickViewer, Viewer } from "@/components/asset-detail/viewer";
import FileInfoViewer from "@/components/asset-detail/viewers/file-info-viewer";
import { hit, version } from "./test-utils";

// Der Bild-Viewer ist hier ein Stellvertreter, der sich auf Wunsch beim Rendern verschluckt.
const imageViewer = vi.hoisted(() => ({ throws: false }));
vi.mock("@/components/asset-detail/viewers/image-viewer", () => ({
  default: () => {
    if (imageViewer.throws) throw new Error("boom");
    return <p>image viewer</p>;
  },
}));

afterEach(() => {
  cleanup();
  imageViewer.throws = false;
  vi.restoreAllMocks();
});

const ASSET = hit("space-boys", "Hull");
const file = (mime: string, path = "hull.bin") => ({
  path,
  sha256: "a".repeat(64),
  role: "main" as const,
  size: 4096,
  mime,
});
const withFile = (mime: string, number = 1, path?: string) =>
  version(ASSET.id, number, { files: [file(mime, path)] });

test("pickViewer: Bilder zeigt der Bild-Viewer, alles andere die Dateiinfo", () => {
  const picked = (mime: string, type: "image" | "other" = "image") =>
    pickViewer({ asset: { ...ASSET, type }, version: withFile(mime) });
  const imageViewerComponent = picked("image/png");
  expect(imageViewerComponent).not.toBe(FileInfoViewer);
  // Der Dateityp entscheidet, nicht die Bezeichnung des Assets.
  expect(picked("image/svg+xml", "other")).toBe(imageViewerComponent);
  expect(picked("image/webp")).toBe(imageViewerComponent);
  // MIME-Parameter ändern den Typ nicht.
  expect(picked("image/png; charset=binary")).toBe(imageViewerComponent);
  expect(picked("image/svg+xml;charset=utf-8", "other")).toBe(imageViewerComponent);
  expect(picked("image/tiff")).toBe(FileInfoViewer);
  expect(picked("application/zip")).toBe(FileInfoViewer);
  expect(picked("model/gltf-binary", "other")).toBe(FileInfoViewer);
});

test("zeigt den gewählten Viewer, sobald er geladen ist", async () => {
  render(<Viewer asset={ASSET} version={withFile("image/png")} />);
  expect(await screen.findByText("image viewer")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("wirft ein Viewer beim Rendern, bleibt der Rest der Seite stehen und die Dateiinfo mit Download erscheint", async () => {
  // React meldet abgefangene Fehler auf der Konsole; das ist hier gewollt, soll aber die Testausgabe nicht füllen.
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
  expect(screen.getByRole("heading", { name: "Hull" })).toBeTruthy(); // die Seite um den Viewer lebt
  expect(screen.getByRole("link", { name: "Download" }).getAttribute("href")).toBe(
    `/api/v1/assets/${ASSET.id}/versions/2/files/hull-v2.png`,
  );
  expect(screen.getByText("hull-v2.png")).toBeTruthy();
  expect(screen.queryByText("image viewer")).toBeNull();
  expect(log).toHaveBeenCalled();
});

test("eine andere Version versucht den Viewer neu", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  imageViewer.throws = true;
  const { rerender } = render(<Viewer asset={ASSET} version={withFile("image/png", 1)} />);
  await screen.findByRole("alert");

  imageViewer.throws = false;
  rerender(<Viewer asset={ASSET} version={withFile("image/png", 2)} />);
  expect(await screen.findByText("image viewer")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("ohne Viewer für den Typ gibt es keinen Hinweis, nur die Dateiinfo", async () => {
  render(<Viewer asset={ASSET} version={withFile("application/zip", 1, "hull.zip")} />);
  expect(await screen.findByRole("link", { name: "Download" })).toBeTruthy();
  expect(screen.getByText("No preview for this file type yet.")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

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

test("pickViewer: Bilder zeigt der Bild-Viewer, Modelle der 3D-Viewer, Text der Text-Viewer, alles andere die Dateiinfo", () => {
  const picked = (
    mime: string,
    type: "image" | "model" | "text" | "other" = "image",
    path?: string,
  ) => pickViewer({ asset: { ...ASSET, type }, version: withFile(mime, 1, path) });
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

  // glTF nach MIME-Typ (auch mit Parametern) oder Endung; andere Modellformate ebenso, denn der 3D-Viewer sieht
  // dort nach der Vorschau `preview-glb` und fällt sonst selbst auf die Dateiinfo zurück.
  const modelViewerComponent = picked("model/gltf-binary", "other");
  expect(modelViewerComponent).not.toBe(FileInfoViewer);
  expect(modelViewerComponent).not.toBe(imageViewerComponent);
  expect(picked("model/gltf+json; charset=utf-8", "other")).toBe(modelViewerComponent);
  expect(picked("application/octet-stream", "other", "hull.glb")).toBe(modelViewerComponent);
  expect(picked("application/x-blender", "other", "ship.blend")).toBe(modelViewerComponent);
  expect(picked("application/octet-stream", "model", "ship.max")).toBe(modelViewerComponent);
  expect(picked("application/octet-stream", "other", "ship.max")).toBe(FileInfoViewer);

  // Text nach MIME-Typ oder Endung; der Server hält für `.tscn`, `.gd` oder `.yaml` oft nur einen allgemeinen Typ.
  const textViewerComponent = picked("text/plain", "text", "notes.txt");
  expect(textViewerComponent).not.toBe(FileInfoViewer);
  expect(textViewerComponent).not.toBe(imageViewerComponent);
  expect(textViewerComponent).not.toBe(modelViewerComponent);
  expect(picked("application/octet-stream", "other", "level.tscn")).toBe(textViewerComponent);
  expect(picked("application/octet-stream", "other", "player.gd")).toBe(textViewerComponent);
  expect(picked("text/markdown; charset=utf-8", "other", "notes.md")).toBe(textViewerComponent);
  expect(picked("application/json", "other", "data")).toBe(textViewerComponent);
  // Auch ein Asset, das jemand auf „Text“ gestellt hat, bekommt den Text-Viewer (er prüft beim Laden auf Binärdaten).
  expect(picked("application/octet-stream", "text", "log.dat")).toBe(textViewerComponent);
  expect(picked("application/octet-stream", "other", "log.dat")).toBe(FileInfoViewer);
  expect(picked("application/zip", "other", "pack.zip")).toBe(FileInfoViewer);
  // Bild und Modell gehen vor: SVG und glTF sind auch Text, aber der Viewer für sie ist der bessere.
  expect(picked("image/svg+xml", "text", "logo.svg")).toBe(imageViewerComponent);
  expect(picked("text/plain", "text", "hull.glb")).toBe(modelViewerComponent);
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
  // Ein Fehler beim Rendern bliebe beim nächsten Versuch derselbe: kein „Try again“ (nur für einen Chunk, der nicht kam).
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  // Der Hinweis auf den Ausfall widerspricht nicht „noch keine Vorschau“: Es gibt einen Viewer, er ist nur ausgefallen.
  expect(screen.queryByText("No preview for this file type yet.")).toBeNull();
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

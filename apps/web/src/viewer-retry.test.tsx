import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { pickViewer, Viewer } from "@/components/asset-detail/viewer";
import { hit, version } from "./test-utils";

// Ein Import, der scheitert, lässt sich hier nicht nachstellen (vitest verpackt den Fehler in seine eigene Meldung).
// Statt dessen wirft der Viewer, bis `chunk.available` gilt, die Meldung, die Chrome für einen verfehlten Chunk gibt;
// die Grenze um den Viewer fängt beides gleich ab und erkennt es als Chunk-Fehler.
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
});

const asset = hit("space-boys", "Hull");
const png = version(asset.id, 1, {
  files: [
    { path: "hull.png", sha256: "a".repeat(64), role: "main", size: 2048, mime: "image/png" },
  ],
});

test("fehlt der Chunk eines Viewers, bietet die Dateiinfo „Try again“: neuer Ladeversuch, dann der Viewer", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  render(<Viewer asset={asset} version={png} />);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "The preview could not be shown",
  );
  expect(screen.getByRole("link", { name: "Download" })).toBeTruthy();
  // `lazy` merkt sich einen Fehlschlag; für den neuen Versuch braucht der Viewer eine neue Komponente.
  const failed = pickViewer({ asset, version: png });

  // Noch immer weg: Der Versuch scheitert wieder, Dateiinfo und Knopf bleiben.
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(pickViewer({ asset, version: png })).not.toBe(failed);

  // Jetzt ist er da: Der Viewer erscheint, Hinweis und Knopf verschwinden.
  chunk.available = true;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("image viewer")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("beim Wechsel zu einem anderen Asset mit derselben Versionsnummer beginnt der Viewer neu", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const view = render(<Viewer asset={asset} version={png} />);
  expect(await screen.findByRole("alert")).toBeTruthy();

  // Ein anderes Asset, ebenfalls Version 1: Der Fehlerzustand der Grenze gehört zum vorigen und fällt weg.
  chunk.available = true;
  const other = hit("space-boys", "Deck");
  view.rerender(<Viewer asset={other} version={version(other.id, 1, { files: png.files })} />);
  expect(await screen.findByText("image viewer")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("ohne Ausfall zeigt der Viewer weder Hinweis noch „Try again“", async () => {
  chunk.available = true;
  render(<Viewer asset={asset} version={png} />);
  expect(await screen.findByText("image viewer")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

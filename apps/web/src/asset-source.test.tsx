import type { Asset, Candidate, SearchHit, Version } from "@kiste/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AssetSourceProvider } from "@/components/asset-detail/asset-source-context";
import type { ModelSceneProps } from "@/components/asset-detail/model-scene";
import {
  pickViewer,
  Viewer,
  type ViewerAsset,
  type ViewerProps,
  type ViewerVersion,
} from "@/components/asset-detail/viewer";
import FileInfoViewer from "@/components/asset-detail/viewers/file-info-viewer";
import type { AssetSource, SourceFile, SourceRenditionList } from "@/lib/asset-source";
import type { LoadedModel } from "@/lib/load-model";
import { isModel } from "@/lib/model-source";
import { isText, TEXT_LIMIT } from "@/lib/text-source";
import { viewableImage } from "@/lib/version-info";
import { candidate } from "./test-candidates";
import { hit, version } from "./test-utils";

// Ohne WebGL: Das Laden des Modells ist ein Spion, die Szene ein Stellvertreter (wie in model-viewer.test.tsx).
const fake = vi.hoisted(() => ({ loadModel: vi.fn(), disposeModel: vi.fn() }));
vi.mock("@/lib/load-model", () => ({ loadModel: fake.loadModel, disposeModel: fake.disposeModel }));
vi.mock("@/components/asset-detail/model-scene", () => ({
  ModelScene: ({ onDrawn }: ModelSceneProps) => {
    useEffect(() => onDrawn(), [onDrawn]);
    return <div data-testid="scene" />;
  },
}));

/** Eine Quelle wie die der Gastseite: andere Adressen (Token im Pfad), keine Hashes, keine IDs. */
const BASE = "/guest/t0ken/files/";
function guestSource(renditions: SourceRenditionList = { status: "none", items: [] }): AssetSource {
  return {
    fileUrl: (path) => `${BASE}${path.split("/").map(encodeURIComponent).join("/")}`,
    renditionUrl: (rendition) => `/guest/t0ken/renditions/${rendition.kind}`,
    renditions: () => ({ queryKey: ["guest", "renditions"], queryFn: async () => renditions }),
    fileKey: (file) => ["guest", "file", file.path],
  };
}

/** Asset und Version so, wie die Gast-DTO sie liefert: ohne `id`, ohne `sha256`, ohne `status`. */
const ASSET = { name: "Hull", type: "image" } satisfies ViewerAsset;
const file = (path: string, mime: string, size = 2048): SourceFile => ({
  path,
  mime,
  size,
  role: "main",
});
const guestVersion = (main: SourceFile, metadata: Record<string, unknown> = {}) =>
  ({ number: 2, metadata, files: [main] }) satisfies ViewerVersion;

// Die bisherigen Typen bleiben zuweisbar (geprüft von `pnpm typecheck`).
const _asset = (asset: Asset) => asset satisfies ViewerAsset;
const _hit = (hit: SearchHit) => hit satisfies ViewerAsset;
const _version = (version: Version) => version satisfies ViewerVersion;
const _candidate = (candidate: Candidate) => candidate satisfies ViewerVersion;
void [_asset, _hit, _version, _candidate];

/** Alle Abrufe, die über `fetch` gehen; für Text-Dateien mit einer Antwort. */
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response("Erste Zeile\n"));
  vi.stubGlobal("fetch", fetchMock);
  fake.loadModel.mockResolvedValue({
    id: "model",
    hidden: { roots: [] },
  } as unknown as LoadedModel);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function show(props: ViewerProps, source: AssetSource, View = Viewer) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AssetSourceProvider value={source}>
        <View {...props} />
      </AssetSourceProvider>
    </QueryClientProvider>,
  );
}

/** Keine Adresse der Seite und kein Abruf zeigt auf die Session-API. */
function expectNoSessionApi() {
  const urls = [
    ...fetchMock.mock.calls.map(([url]) => String(url)),
    ...[...document.querySelectorAll("[src]")].map((el) => el.getAttribute("src") ?? ""),
    ...[...document.querySelectorAll("[href]")].map((el) => el.getAttribute("href") ?? ""),
    ...fake.loadModel.mock.calls.flatMap(([source]) => [source.url, source.base ?? ""]),
  ];
  expect(urls.filter((url) => url.startsWith("/api/v1/"))).toEqual([]);
}

describe("mit eigener Quelle kommen alle Adressen aus ihr", () => {
  test("Bild-Viewer: Original und Vorschau", async () => {
    const renditions: SourceRenditionList = {
      status: "done",
      items: [{ kind: "thumb-1024", mime: "image/webp", size: 900 }],
    };
    const png = guestVersion(file("rumpf v2.png", "image/png"), {
      auto: { image: { width: 400, height: 300 } },
    });
    show({ asset: ASSET, version: png }, guestSource(renditions));
    const sources = () =>
      [...document.querySelectorAll("img")].map((img) => img.getAttribute("src"));
    // Erst die Vorschau; ist sie geladen, kommt das Original dazu (jsdom lädt keine Bilder).
    await waitFor(() => expect(sources()).toEqual(["/guest/t0ken/renditions/thumb-1024"]));
    fireEvent.load(document.querySelector("img") as HTMLImageElement);
    expect(sources()).toEqual(["/guest/t0ken/renditions/thumb-1024", `${BASE}rumpf%20v2.png`]);
    expectNoSessionApi();
  });

  test("3D-Viewer: glTF direkt mit base, ohne nach Renditions zu fragen", async () => {
    const gltf = guestVersion(file("models/hull.gltf", "model/gltf+json"));
    const queryFn = vi.fn(
      async (): Promise<SourceRenditionList> => ({ status: "none", items: [] }),
    );
    const source = { ...guestSource(), renditions: () => ({ queryKey: ["guest", "r"], queryFn }) };
    show({ asset: { ...ASSET, type: "model" }, version: gltf }, source);
    expect(await screen.findByTestId("scene")).toBeTruthy();
    expect(fake.loadModel).toHaveBeenCalledExactlyOnceWith(
      {
        url: `${BASE}models/hull.gltf`,
        base: BASE,
        preview: false,
      },
      expect.anything(),
    );
    // Ein glTF braucht keine Vorschau: Die Abfrage der Renditions läuft nicht.
    expect(queryFn).not.toHaveBeenCalled();
    expectNoSessionApi();
  });

  test("3D-Viewer: .blend mit der Rendition preview-glb", async () => {
    const blend = guestVersion(file("ship.blend", "application/x-blender", 9000));
    const renditions: SourceRenditionList = {
      status: "done",
      items: [{ kind: "preview-glb", mime: "model/gltf-binary", size: 896 }],
    };
    show({ asset: { ...ASSET, type: "model" }, version: blend }, guestSource(renditions));
    expect(await screen.findByTestId("scene")).toBeTruthy();
    expect(fake.loadModel).toHaveBeenCalledExactlyOnceWith(
      {
        url: "/guest/t0ken/renditions/preview-glb",
        preview: true,
      },
      expect.anything(),
    );
    expectNoSessionApi();
  });

  test("Text-Viewer: der Text über die Adresse der Quelle, bei großen Dateien mit Range-Kopf", async () => {
    const notes = guestVersion(file("notes.txt", "text/plain", TEXT_LIMIT + 1));
    show({ asset: { ...ASSET, type: "text" }, version: notes }, guestSource());
    expect(await screen.findByText("Erste Zeile")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`${BASE}notes.txt`, {
      signal: expect.any(AbortSignal),
      headers: { Range: `bytes=0-${TEXT_LIMIT - 1}` },
    });
    // Der Download unter dem Hinweis „abgeschnitten“ zeigt auch auf die Quelle.
    expect(
      screen.getAllByRole("link", { name: "Download" }).map((a) => a.getAttribute("href")),
    ).toContain(`${BASE}notes.txt`);
    expectNoSessionApi();
  });

  test("Dateiinfo: der Download über die Adresse der Quelle", async () => {
    const zip = guestVersion(file("Höhe#1?.zip", "application/zip"));
    show({ asset: { ...ASSET, type: "other" }, version: zip }, guestSource(), FileInfoViewer);
    expect(screen.getByRole("link", { name: "Download" }).getAttribute("href")).toBe(
      `${BASE}H%C3%B6he%231%3F.zip`,
    );
    expectNoSessionApi();
  });
});

test("die Auswahl des Viewers nimmt Asset und Version ohne id und ohne sha256", () => {
  const png = guestVersion(file("a.png", "image/png"));
  const glb = guestVersion(file("a.glb", "model/gltf-binary"));
  const md = guestVersion(file("a.md", "text/markdown"));
  expect(viewableImage(png)?.path).toBe("a.png");
  expect(isModel(ASSET, glb)).toBe(true);
  expect(isText(ASSET, md)).toBe(true);
  expect(pickViewer({ asset: ASSET, version: png })).not.toBe(FileInfoViewer);
  expect(
    pickViewer({ asset: ASSET, version: guestVersion(file("a.zip", "application/zip")) }),
  ).toBe(FileInfoViewer);
});

test("ohne Provider und ohne asset.id wirft die Session-Quelle", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const client = new QueryClient();
  expect(() =>
    render(
      <QueryClientProvider client={client}>
        <FileInfoViewer asset={ASSET} version={guestVersion(file("a.zip", "application/zip"))} />
      </QueryClientProvider>,
    ),
  ).toThrow(/asset\.id/);
});

test("ohne Provider mit asset.id: die Adressen der Session-API wie bisher", () => {
  const asset = hit("space-boys", "Hull", { type: "other" });
  const zip = version(asset.id, 4, {
    files: [
      { path: "a b.zip", sha256: "a".repeat(64), role: "main", size: 9, mime: "application/zip" },
    ],
  });
  render(<FileInfoViewer asset={asset} version={zip} />);
  expect(screen.getByRole("link", { name: "Download" }).getAttribute("href")).toBe(
    `/api/v1/assets/${asset.id}/versions/4/files/a%20b.zip`,
  );
});

test("Kandidaten passen als Version", () => {
  const set = hit("space-boys", "Run", { kind: "candidate_set" });
  render(<FileInfoViewer asset={set} version={candidate(set.id, 7)} />);
  expect(screen.getByRole("link", { name: "Download" }).getAttribute("href")).toBe(
    `/api/v1/assets/${set.id}/versions/7/files/7.png`,
  );
});

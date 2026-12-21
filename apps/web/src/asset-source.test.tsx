import type { Asset, Candidate, SearchHit, Version } from "@quirkfish/kiste-api";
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

// Without WebGL: loading the model is a spy, the scene a stand-in (as in model-viewer.test.tsx).
const fake = vi.hoisted(() => ({ loadModel: vi.fn(), disposeModel: vi.fn() }));
vi.mock("@/lib/load-model", () => ({ loadModel: fake.loadModel, disposeModel: fake.disposeModel }));
vi.mock("@/components/asset-detail/model-scene", () => ({
  ModelScene: ({ onDrawn }: ModelSceneProps) => {
    useEffect(() => onDrawn(), [onDrawn]);
    return <div data-testid="scene" />;
  },
}));

/** A source like the guest page's: different addresses (token in the path), no hashes, no IDs. */
const BASE = "/guest/t0ken/files/";
function guestSource(renditions: SourceRenditionList = { status: "none", items: [] }): AssetSource {
  return {
    fileUrl: (path) => `${BASE}${path.split("/").map(encodeURIComponent).join("/")}`,
    renditionUrl: (rendition) => `/guest/t0ken/renditions/${rendition.kind}`,
    renditions: () => ({ queryKey: ["guest", "renditions"], queryFn: async () => renditions }),
    fileKey: (file) => ["guest", "file", file.path],
  };
}

/** Asset and version as the guest DTO delivers them: without `id`, `sha256` or `status`. */
const ASSET = { name: "Hull", type: "image" } satisfies ViewerAsset;
const file = (path: string, mime: string, size = 2048): SourceFile => ({
  path,
  mime,
  size,
  role: "main",
});
const guestVersion = (main: SourceFile, metadata: Record<string, unknown> = {}) =>
  ({ number: 2, metadata, files: [main] }) satisfies ViewerVersion;

// The existing types stay assignable (checked by `pnpm typecheck`).
const _asset = (asset: Asset) => asset satisfies ViewerAsset;
const _hit = (hit: SearchHit) => hit satisfies ViewerAsset;
const _version = (version: Version) => version satisfies ViewerVersion;
const _candidate = (candidate: Candidate) => candidate satisfies ViewerVersion;
void [_asset, _hit, _version, _candidate];

/** All requests that go through `fetch`; answers with a body for text files. */
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response("First line\n"));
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

/** No address on the page and no request points to the session API. */
function expectNoSessionApi() {
  const urls = [
    ...fetchMock.mock.calls.map(([url]) => String(url)),
    ...[...document.querySelectorAll("[src]")].map((el) => el.getAttribute("src") ?? ""),
    ...[...document.querySelectorAll("[href]")].map((el) => el.getAttribute("href") ?? ""),
    ...fake.loadModel.mock.calls.flatMap(([source]) => [source.url, source.base ?? ""]),
  ];
  expect(urls.filter((url) => url.startsWith("/api/v1/"))).toEqual([]);
}

describe("with its own source, all addresses come from it", () => {
  test("image viewer: original and preview", async () => {
    const renditions: SourceRenditionList = {
      status: "done",
      items: [{ kind: "thumb-1024", mime: "image/webp", size: 900 }],
    };
    const png = guestVersion(file("hull v2.png", "image/png"), {
      auto: { image: { width: 400, height: 300 } },
    });
    show({ asset: ASSET, version: png }, guestSource(renditions));
    const sources = () =>
      [...document.querySelectorAll("img")].map((img) => img.getAttribute("src"));
    // Preview first; once it has loaded, the original is added (jsdom loads no images).
    await waitFor(() => expect(sources()).toEqual(["/guest/t0ken/renditions/thumb-1024"]));
    fireEvent.load(document.querySelector("img") as HTMLImageElement);
    expect(sources()).toEqual(["/guest/t0ken/renditions/thumb-1024", `${BASE}hull%20v2.png`]);
    expectNoSessionApi();
  });

  test("3D viewer: glTF directly with base, without asking for renditions", async () => {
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
    // A glTF needs no preview: the renditions query does not run.
    expect(queryFn).not.toHaveBeenCalled();
    expectNoSessionApi();
  });

  test("3D viewer: .blend with the preview-glb rendition", async () => {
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

  test("text viewer: the text via the source's address, with a Range header for large files", async () => {
    const notes = guestVersion(file("notes.txt", "text/plain", TEXT_LIMIT + 1));
    show({ asset: { ...ASSET, type: "text" }, version: notes }, guestSource());
    expect(await screen.findByText("First line")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`${BASE}notes.txt`, {
      signal: expect.any(AbortSignal),
      headers: { Range: `bytes=0-${TEXT_LIMIT - 1}` },
    });
    // The download below the “truncated” notice also points to the source.
    expect(
      screen.getAllByRole("link", { name: "Download" }).map((a) => a.getAttribute("href")),
    ).toContain(`${BASE}notes.txt`);
    expectNoSessionApi();
  });

  test("file info: the download via the source's address", async () => {
    // Non-ASCII and reserved characters in the file name must be percent-encoded.
    const zip = guestVersion(file("Höhe#1?.zip", "application/zip"));
    show({ asset: { ...ASSET, type: "other" }, version: zip }, guestSource(), FileInfoViewer);
    expect(screen.getByRole("link", { name: "Download" }).getAttribute("href")).toBe(
      `${BASE}H%C3%B6he%231%3F.zip`,
    );
    expectNoSessionApi();
  });
});

test("viewer selection takes asset and version without id and sha256", () => {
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

test("without a provider and without asset.id the session source throws", () => {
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

test("without a provider with asset.id: the session API addresses as before", () => {
  const asset = hit("moonbase", "Hull", { type: "other" });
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

test("candidates fit as a version", () => {
  const set = hit("moonbase", "Run", { kind: "candidate_set" });
  render(<FileInfoViewer asset={set} version={candidate(set.id, 7)} />);
  expect(screen.getByRole("link", { name: "Download" }).getAttribute("href")).toBe(
    `/api/v1/assets/${set.id}/versions/7/files/7.png`,
  );
});

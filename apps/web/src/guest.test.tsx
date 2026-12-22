import type { SharedAsset } from "@quirkfish/kiste-api";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { useEffect } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ModelSceneProps } from "@/components/asset-detail/model-scene";
import { guestSource, toViewerVersion } from "@/components/guest/guest-source";
import { SOURCE_URL } from "@/lib/about";
import type { LoadedModel } from "@/lib/load-model";
import { TEXT_LIMIT } from "@/lib/text-source";
import { imageSize, modelStats } from "@/lib/version-info";
import {
  type Call,
  type FakeShared,
  type FakeState,
  fakeServer,
  refetchOnce,
  renderApp,
  sharedAsset,
} from "./test-utils";

// The guest page `/s/$token` (F-76, ADR 0019): no sign-in, no app shell, only the guest routes.

// No WebGL: loading the model is a spy, the scene a stand-in (as in model-viewer.test.tsx).
const fake = vi.hoisted(() => ({ loadModel: vi.fn(), disposeModel: vi.fn() }));
vi.mock("@/lib/load-model", () => ({ loadModel: fake.loadModel, disposeModel: fake.disposeModel }));
vi.mock("@/components/asset-detail/model-scene", () => ({
  ModelScene: ({ onDrawn }: ModelSceneProps) => {
    useEffect(() => onDrawn(), [onDrawn]);
    return <div data-testid="scene" />;
  },
}));

const TOKEN = "shr_GuestToken0123456789abcdefghijklmno";
const BASE = `/api/v1/shared/${TOKEN}`;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.sessionStorage.clear();
  document.title = "Kiste";
});

/** The fake with a guest link under `TOKEN` (or none); nobody is signed in, `/auth/me` answers 401. */
function serve(link?: FakeShared, state: Partial<FakeState> = {}) {
  const full: FakeState = {
    loggedIn: false,
    shared: link ? { [TOKEN]: link } : {},
    ...state,
  };
  fake.loadModel.mockResolvedValue({
    id: "model",
    hidden: { roots: [] },
  } as unknown as LoadedModel);
  return { state: full, calls: fakeServer(full) };
}

/** Renders the guest page and waits for the heading with the name. */
async function open(name = "Hull", token = TOKEN) {
  const router = renderApp(`/s/${token}`);
  await screen.findByRole("heading", { name, level: 1 });
  return router;
}

function expectOnlySourceLink(link: HTMLElement) {
  expect(link.getAttribute("href")).toBe(SOURCE_URL);
  expect(link.getAttribute("rel")).toContain("noreferrer");
}

/** All requests went to this link's guest routes, and all addresses on the page point there. */
function expectOnlyGuestRoutes(calls: Call[]) {
  expect(calls.length).toBeGreaterThan(0);
  expect(calls.map((c) => c.route).filter((r) => !r.startsWith(`GET /shared/${TOKEN}`))).toEqual(
    [],
  );
  const urls = [
    ...[...document.querySelectorAll("[src]")].map((el) => el.getAttribute("src") ?? ""),
    ...[...document.querySelectorAll("[href]")].map((el) => el.getAttribute("href") ?? ""),
    ...fake.loadModel.mock.calls.flatMap(([source]) => [source.url, source.base ?? ""]),
  ].filter(Boolean);
  // The only other address is the source link at the foot, without a `Referer` (the page address contains the token).
  expect(urls.filter((url) => !url.startsWith(`${BASE}/`))).toEqual([SOURCE_URL]);
  expectOnlySourceLink(screen.getByRole("link", { name: "Source code" }));
}

/** The main file download below the viewer: a link with `download` to the file route. */
function downloads() {
  return screen
    .getAllByRole("link", { name: "Download" })
    .map((a) => ({ href: a.getAttribute("href"), download: a.hasAttribute("download") }));
}

const image = (): FakeShared => ({
  asset: sharedAsset({
    version: {
      number: 2,
      file: { path: "hull v2.png", size: 4096, mime: "image/png" },
      renditions: [{ kind: "thumb-1024", size: 900, mime: "image/webp" }],
      image: { width: 400, height: 300 },
    },
  }),
});

describe("shell and security", () => {
  test("without sign-in: no redirect, no app shell, only the guest routes", async () => {
    const { calls } = serve(image());
    const router = await open();
    expect(router.state.location.pathname).toBe(`/s/${TOKEN}`);
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(document.querySelector("#sidebar")).toBeNull();
    expect(screen.queryByRole("button", { name: /sign in|menu/i })).toBeNull();
    expect(screen.getByText("Kiste")).toBeTruthy();
    // No link into the app: every link on the page is a download of the guest link.
    await waitFor(() => expect(document.querySelector("img")).not.toBeNull());
    fireEvent.load(document.querySelector("img") as HTMLImageElement);
    expectOnlyGuestRoutes(calls);
    expect(calls.map((c) => c.route)).not.toContain("GET /auth/me");
  });

  test("the token is not in the page text, not in browser storage and not in the title", async () => {
    serve(image());
    await open();
    expect(document.body.textContent).not.toContain(TOKEN);
    expect(document.title).toBe("Hull – Kiste");
    expect(document.title).not.toContain(TOKEN);
    const stored = [window.localStorage, window.sessionStorage].flatMap((s) =>
      Object.keys(s).map((k) => `${k}=${s.getItem(k)}`),
    );
    expect(stored.join("\n")).not.toContain(TOKEN);
    expect(document.cookie).not.toContain(TOKEN);
  });

  test("the document title is reset when leaving", async () => {
    serve(image());
    const router = await open();
    expect(document.title).toBe("Hull – Kiste");
    await router.navigate({ to: "/login" });
    await screen.findByRole("heading", { name: "Sign in" });
    expect(document.title).toBe("Kiste");
  });
});

describe("the viewers via the guest source", () => {
  test("image: name, as of, valid until, preview thumb-1024, then the original, download of the main file", async () => {
    const { calls } = serve(image());
    await open();
    expect(screen.getByText("As of v2")).toBeTruthy();
    expect(screen.getByText("Image")).toBeTruthy();
    expect(screen.getByText(/^Valid until /)).toBeTruthy();
    const sources = () =>
      [...document.querySelectorAll("img")].map((img) => img.getAttribute("src"));
    await waitFor(() => expect(sources()).toEqual([`${BASE}/renditions/thumb-1024`]));
    fireEvent.load(document.querySelector("img") as HTMLImageElement);
    expect(sources()).toEqual([`${BASE}/renditions/thumb-1024`, `${BASE}/files/hull%20v2.png`]);
    expect(downloads()).toEqual([{ href: `${BASE}/files/hull%20v2.png`, download: true }]);
    expectOnlyGuestRoutes(calls);
  });

  test("a long name wraps", async () => {
    const name = "A-very-long-name-without-spaces-".repeat(5);
    serve({ asset: sharedAsset({ name }) });
    await open(name);
    expect(screen.getByRole("heading", { level: 1 }).className).toContain(
      "[overflow-wrap:anywhere]",
    );
  });

  test("3D: a .glb loads via the file route", async () => {
    const { calls } = serve({
      asset: sharedAsset({
        name: "Box",
        type: "model",
        version: {
          file: { path: "box.glb", size: 896, mime: "model/gltf-binary" },
          model: { triangles: 12, size: [2, 1, 0.5], fromPreview: false },
        },
      }),
    });
    await open("Box");
    expect(await screen.findByTestId("scene")).toBeTruthy();
    expect(fake.loadModel).toHaveBeenCalledExactlyOnceWith(
      {
        url: `${BASE}/files/box.glb`,
        base: `${BASE}/files/`,
        preview: false,
      },
      expect.anything(),
    );
    expect(screen.getByText("12 triangles")).toBeTruthy();
    expectOnlyGuestRoutes(calls);
  });

  test("3D: a .blend loads its preview via /renditions/preview-glb", async () => {
    const { calls } = serve({
      asset: sharedAsset({
        name: "Ship",
        type: "model",
        version: {
          file: { path: "ship.blend", size: 9000, mime: "application/x-blender" },
          renditions: [{ kind: "preview-glb", size: 896, mime: "model/gltf-binary" }],
          model: { triangles: 12, fromPreview: true },
        },
      }),
    });
    await open("Ship");
    expect(await screen.findByTestId("scene")).toBeTruthy();
    expect(fake.loadModel).toHaveBeenCalledExactlyOnceWith(
      {
        url: `${BASE}/renditions/preview-glb`,
        preview: true,
      },
      expect.anything(),
    );
    expect(downloads()).toEqual([{ href: `${BASE}/files/ship.blend`, download: true }]);
    expectOnlyGuestRoutes(calls);
  });

  test("3D: a .gltf loads external files only under /api/v1/shared/<token>/files/", async () => {
    const { calls } = serve({
      asset: sharedAsset({
        name: "Hull",
        type: "model",
        version: { file: { path: "models/hull.gltf", size: 500, mime: "model/gltf+json" } },
      }),
    });
    await open();
    expect(await screen.findByTestId("scene")).toBeTruthy();
    const [source] = fake.loadModel.mock.calls[0] ?? [];
    expect(source).toEqual({
      url: `${BASE}/files/models/hull.gltf`,
      base: `${BASE}/files/`,
      preview: false,
    });
    const { allowedUrl } = await import("@/lib/model-source");
    const origin = window.location.origin;
    expect(allowedUrl("textures/hull.png", source, origin)).toBeUndefined();
    expect(allowedUrl(`${origin}${BASE}/files/models/hull.bin`, source, origin)).toBe(
      `${origin}${BASE}/files/models/hull.bin`,
    );
    expect(allowedUrl(`${origin}/api/v1/blobs/${"a".repeat(64)}`, source, origin)).toBeUndefined();
    expect(allowedUrl(`${origin}/api/v1/shared/other/files/x.bin`, source, origin)).toBeUndefined();
    expectOnlyGuestRoutes(calls);
  });

  test("text: the beginning of a large file via Range", async () => {
    const { calls } = serve({
      asset: sharedAsset({
        name: "Notes",
        type: "text",
        version: { file: { path: "notes.txt", size: TEXT_LIMIT + 10, mime: "text/plain" } },
      }),
      content: "First line\nSecond line\n",
    });
    await open("Notes");
    expect(await screen.findByText("First line")).toBeTruthy();
    const file = calls.find((c) => c.route === `GET /shared/${TOKEN}/files/notes.txt`);
    expect(file?.headers.get("range")).toBe(`bytes=0-${TEXT_LIMIT - 1}`);
    expectOnlyGuestRoutes(calls);
  });

  test("text: Markdown appears rendered", async () => {
    const { calls } = serve({
      asset: sharedAsset({
        name: "Readme",
        type: "text",
        version: { file: { path: "README.md", size: 40, mime: "text/markdown" } },
      }),
      content: "# Heading\n\nText with **emphasis**.\n",
    });
    await open("Readme");
    expect(await screen.findByRole("heading", { name: "Heading", level: 1 })).toBeTruthy();
    expectOnlyGuestRoutes(calls);
  });

  test("text: a binary file falls back to the file info", async () => {
    serve({
      asset: sharedAsset({
        name: "Data",
        type: "text",
        version: { file: { path: "data.txt", size: 8, mime: "text/plain" } },
      }),
      content: "ab\u0000cd",
    });
    await open("Data");
    expect(await screen.findByText("data.txt")).toBeTruthy();
    expect(new Set(downloads().map((d) => d.href))).toEqual(new Set([`${BASE}/files/data.txt`]));
  });

  test("everything else: file info with download, without comments or status", async () => {
    const { calls } = serve({
      asset: sharedAsset({
        name: "Package",
        type: "other",
        // Umlaut, `#` and `?` are deliberate: the address must encode them.
        version: { file: { path: "Höhe#1?.zip", size: 2048, mime: "application/zip" } },
      }),
    });
    await open("Package");
    expect(screen.getByText("Höhe#1?.zip")).toBeTruthy();
    const href = `${BASE}/files/H%C3%B6he%231%3F.zip`;
    expect(downloads()).toEqual([
      { href, download: true },
      { href, download: true },
    ]);
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/\b(comments?|status|draft|review|approved|rejected)\b/i);
    expectOnlyGuestRoutes(calls);
  });
});

describe("toViewerVersion", () => {
  const dto = (version: Partial<SharedAsset["version"]>) => sharedAsset({ version });

  test("image: imageSize reads the size from the DTO", () => {
    const version = toViewerVersion(dto({ image: { width: 400, height: 300 } }));
    expect(imageSize(version)).toEqual({ width: 400, height: 300 });
    expect(version.files).toEqual([
      { path: "hull.png", size: 2048, mime: "image/png", role: "main" },
    ]);
    expect(version.number).toBe(2);
  });

  test("model: modelStats reads triangles and size, with and without fromPreview", () => {
    const direct = toViewerVersion(
      dto({ model: { triangles: 12, size: [2, 1, 0.5], fromPreview: false } }),
    );
    expect(modelStats(direct)).toEqual({ triangles: 12, size: [2, 1, 0.5], fromPreview: false });
    const preview = toViewerVersion(dto({ model: { triangles: 8, fromPreview: true } }));
    expect(modelStats(preview)).toEqual({ triangles: 8, size: undefined, fromPreview: true });
  });

  test("OBJ: orientation and unit of the DTO end up in metadata.model; the dimensions (already in meters) stay", () => {
    const mini = toViewerVersion(
      dto({
        file: { path: "mini.obj", size: 900, mime: "application/octet-stream" },
        model: {
          triangles: 12,
          size: [0.02, 0.0413, 0.016],
          fromPreview: false,
          up: "z",
          unit: "mm",
        },
      }),
    );
    expect(mini.metadata.model).toEqual({ up: "z", unit: "mm" });
    expect(modelStats(mini).size).toEqual([0.02, 0.0413, 0.016]);
  });

  test("text and missing values: undefined or empty stats", () => {
    const text = toViewerVersion(
      dto({ file: { path: "notes.txt", size: 10, mime: "text/plain" } }),
    );
    expect(imageSize(text)).toBeUndefined();
    expect(modelStats(text)).toEqual({
      triangles: undefined,
      size: undefined,
      fromPreview: false,
    });
    expect(text.metadata).toEqual({});
  });

  test("guestSource: addresses encoded per segment, directory with /, renditions from the DTO", async () => {
    const shared = dto({ renditions: [{ kind: "thumb-1024", size: 1, mime: "image/webp" }] });
    const source = guestSource("tok", shared);
    expect(source.fileUrl("a b/c#d.png")).toBe("/api/v1/shared/tok/files/a%20b/c%23d.png");
    expect(source.fileUrl("")).toBe("/api/v1/shared/tok/files/");
    expect(source.renditionUrl({ kind: "thumb-1024", size: 1, mime: "image/webp" })).toBe(
      "/api/v1/shared/tok/renditions/thumb-1024",
    );
    const options = source.renditions();
    const list = await (options.queryFn as () => Promise<unknown>)();
    expect(list).toEqual({ status: "done", items: shared.version.renditions });
    expect(source.fileKey({ path: "a.txt", size: 1, mime: "text/plain", role: "main" })).toEqual([
      "guest",
      "tok",
      "file",
      "a.txt",
    ]);
  });
});

describe("invalid links and errors", () => {
  const INVALID = "This link is not valid (anymore)";

  test("unknown token: the error page without a reason and without retry", async () => {
    const { calls } = serve(image());
    renderApp("/s/bogus");
    expect(await screen.findByRole("heading", { name: INVALID, level: 1 })).toBeTruthy();
    expect(
      screen.getByText("It has expired or was revoked. Ask the person who sent it for a new one."),
    ).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    // `getByRole` fails on a second link.
    expectOnlySourceLink(screen.getByRole("link"));
    expect(calls.map((c) => c.route)).toEqual(["GET /shared/bogus"]);
  });

  test("revoked and expired look the same (both a 404 not_found)", async () => {
    serve();
    renderApp(`/s/${TOKEN}`);
    await screen.findByRole("heading", { name: INVALID });
    const revoked = document.body.innerHTML;
    cleanup();
    serve();
    renderApp("/s/other-token");
    await screen.findByRole("heading", { name: INVALID });
    expect(document.body.innerHTML).toBe(revoked);
  });

  test('a 5xx shows the error message with "Try again", which then loads', async () => {
    const { state } = serve(image(), { failing: [`GET /shared/${TOKEN}`] });
    renderApp(`/s/${TOKEN}`);
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByRole("heading", { name: INVALID })).toBeNull();
    state.failing = [];
    fireEvent.click(retry);
    expect(await screen.findByRole("heading", { name: "Hull", level: 1 })).toBeTruthy();
  });

  test('a network error shows the error message with "Try again"', async () => {
    serve(image(), { offline: [`GET /shared/${TOKEN}`] });
    renderApp(`/s/${TOKEN}`);
    expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: INVALID })).toBeNull();
  });

  test("after a revocation, refetching shows the error page even though data was already there", async () => {
    const { state } = serve(image());
    const router = await open();
    await waitFor(() => expect(document.querySelector("img")).not.toBeNull());
    state.shared = {};
    await refetchOnce(router.options.context.queryClient);
    expect(await screen.findByRole("heading", { name: INVALID })).toBeTruthy();
    expect(document.querySelector("img")).toBeNull();
    // `getByRole` fails on a second link.
    expectOnlySourceLink(screen.getByRole("link"));
  });

  test("a network error while refetching keeps the page", async () => {
    const { state } = serve(image());
    const router = await open();
    state.offline = [`GET /shared/${TOKEN}`];
    await refetchOnce(router.options.context.queryClient);
    expect(screen.getByRole("heading", { name: "Hull", level: 1 })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: INVALID })).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
});

// German UI strings from de.json.
test("German: as of, valid until, download and the error page", async () => {
  await i18n.changeLanguage("de");
  try {
    serve(image());
    await open();
    expect(screen.getByText("Stand v2")).toBeTruthy();
    expect(screen.getByText(/^Gültig bis /)).toBeTruthy();
    expect(screen.getByText("Bild")).toBeTruthy();
    expect(within(document.body).getByRole("link", { name: "Herunterladen" })).toBeTruthy();
    cleanup();
    serve();
    renderApp("/s/gone");
    expect(
      await screen.findByRole("heading", { name: "Dieser Link ist nicht (mehr) gültig" }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Er ist abgelaufen oder wurde widerrufen. Frag die Person, die ihn geschickt hat, nach einem neuen.",
      ),
    ).toBeTruthy();
  } finally {
    await i18n.changeLanguage("en");
  }
});

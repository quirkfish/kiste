import type { SharedAsset } from "@kiste/api";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { useEffect } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ModelSceneProps } from "@/components/asset-detail/model-scene";
import { guestSource, toViewerVersion } from "@/components/guest/guest-source";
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

// Die Gastseite `/s/$token` (F-76, ADR 0019, #215): ohne Anmeldung, ohne App-Rahmen, nur die Gast-Routen.

// Ohne WebGL: Das Laden des Modells ist ein Spion, die Szene ein Stellvertreter (wie in model-viewer.test.tsx).
const fake = vi.hoisted(() => ({ loadModel: vi.fn(), disposeModel: vi.fn() }));
vi.mock("@/lib/load-model", () => ({ loadModel: fake.loadModel, disposeModel: fake.disposeModel }));
vi.mock("@/components/asset-detail/model-scene", () => ({
  ModelScene: ({ onDrawn }: ModelSceneProps) => {
    useEffect(() => onDrawn(), [onDrawn]);
    return <div data-testid="scene" />;
  },
}));

const TOKEN = "shr_GastToken0123456789abcdefghijklmnop";
const BASE = `/api/v1/shared/${TOKEN}`;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.sessionStorage.clear();
  document.title = "Kiste";
});

/** Der Fake mit einem Gast-Link unter `TOKEN` (oder keinem); niemand ist angemeldet, `/auth/me` antwortet 401. */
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

/** Rendert die Gastseite und wartet auf die Überschrift mit dem Namen. */
async function open(name = "Hull", token = TOKEN) {
  const router = renderApp(`/s/${token}`);
  await screen.findByRole("heading", { name, level: 1 });
  return router;
}

/** Alle Abrufe gingen an die Gast-Routen dieses Links, und alle Adressen der Seite zeigen dorthin. */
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
  expect(urls.filter((url) => !url.startsWith(`${BASE}/`))).toEqual([]);
}

/** Der Download der Hauptdatei unter dem Viewer: ein Link mit `download` auf die Datei-Route. */
function downloads() {
  return screen
    .getAllByRole("link", { name: "Download" })
    .map((a) => ({ href: a.getAttribute("href"), download: a.hasAttribute("download") }));
}

const image = (): FakeShared => ({
  asset: sharedAsset({
    version: {
      number: 2,
      file: { path: "rumpf v2.png", size: 4096, mime: "image/png" },
      renditions: [{ kind: "thumb-1024", size: 900, mime: "image/webp" }],
      image: { width: 400, height: 300 },
    },
  }),
});

describe("Rahmen und Sicherheit", () => {
  test("ohne Anmeldung: keine Umleitung, kein App-Rahmen, nur die Gast-Routen", async () => {
    const { calls } = serve(image());
    const router = await open();
    expect(router.state.location.pathname).toBe(`/s/${TOKEN}`);
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(document.querySelector("#sidebar")).toBeNull();
    expect(screen.queryByRole("button", { name: /sign in|menu/i })).toBeNull();
    expect(screen.getByText("Kiste")).toBeTruthy();
    // Kein Link in die App: Jeder Link der Seite ist ein Download des Gast-Links.
    await waitFor(() => expect(document.querySelector("img")).not.toBeNull());
    fireEvent.load(document.querySelector("img") as HTMLImageElement);
    expectOnlyGuestRoutes(calls);
    expect(calls.map((c) => c.route)).not.toContain("GET /auth/me");
  });

  test("das Token steht nicht im Text der Seite, nicht im Browser-Speicher und nicht im Titel", async () => {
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

  test("der Titel des Dokuments wird beim Verlassen zurückgesetzt", async () => {
    serve(image());
    const router = await open();
    expect(document.title).toBe("Hull – Kiste");
    await router.navigate({ to: "/login" });
    await screen.findByRole("heading", { name: "Sign in" });
    expect(document.title).toBe("Kiste");
  });
});

describe("die Viewer über die Gast-Quelle", () => {
  test("Bild: Name, Stand, gültig bis, Vorschau thumb-1024, dann das Original, Download der Hauptdatei", async () => {
    const { calls } = serve(image());
    await open();
    expect(screen.getByText("As of v2")).toBeTruthy();
    expect(screen.getByText("Image")).toBeTruthy();
    expect(screen.getByText(/^Valid until /)).toBeTruthy();
    const sources = () =>
      [...document.querySelectorAll("img")].map((img) => img.getAttribute("src"));
    await waitFor(() => expect(sources()).toEqual([`${BASE}/renditions/thumb-1024`]));
    fireEvent.load(document.querySelector("img") as HTMLImageElement);
    expect(sources()).toEqual([`${BASE}/renditions/thumb-1024`, `${BASE}/files/rumpf%20v2.png`]);
    expect(downloads()).toEqual([{ href: `${BASE}/files/rumpf%20v2.png`, download: true }]);
    expectOnlyGuestRoutes(calls);
  });

  test("ein langer Name bricht um", async () => {
    const name = "Ein-sehr-langer-Name-ohne-Leerzeichen-".repeat(5);
    serve({ asset: sharedAsset({ name }) });
    await open(name);
    expect(screen.getByRole("heading", { level: 1 }).className).toContain(
      "[overflow-wrap:anywhere]",
    );
  });

  test("3D: ein .glb lädt über die Datei-Route", async () => {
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

  test("3D: ein .blend lädt seine Vorschau über /renditions/preview-glb", async () => {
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

  test("3D: ein .gltf lädt externe Dateien nur unter /api/v1/shared/<token>/files/", async () => {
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

  test("Text: der Anfang einer großen Datei per Range", async () => {
    const { calls } = serve({
      asset: sharedAsset({
        name: "Notes",
        type: "text",
        version: { file: { path: "notes.txt", size: TEXT_LIMIT + 10, mime: "text/plain" } },
      }),
      content: "Erste Zeile\nZweite Zeile\n",
    });
    await open("Notes");
    expect(await screen.findByText("Erste Zeile")).toBeTruthy();
    const file = calls.find((c) => c.route === `GET /shared/${TOKEN}/files/notes.txt`);
    expect(file?.headers.get("range")).toBe(`bytes=0-${TEXT_LIMIT - 1}`);
    expectOnlyGuestRoutes(calls);
  });

  test("Text: Markdown erscheint gerendert", async () => {
    const { calls } = serve({
      asset: sharedAsset({
        name: "Readme",
        type: "text",
        version: { file: { path: "README.md", size: 40, mime: "text/markdown" } },
      }),
      content: "# Überschrift\n\nText mit **Betonung**.\n",
    });
    await open("Readme");
    expect(await screen.findByRole("heading", { name: "Überschrift", level: 1 })).toBeTruthy();
    expectOnlyGuestRoutes(calls);
  });

  test("Text: eine Binärdatei fällt auf die Dateiinfo zurück", async () => {
    serve({
      asset: sharedAsset({
        name: "Daten",
        type: "text",
        version: { file: { path: "daten.txt", size: 8, mime: "text/plain" } },
      }),
      content: "ab\u0000cd",
    });
    await open("Daten");
    expect(await screen.findByText("daten.txt")).toBeTruthy();
    expect(new Set(downloads().map((d) => d.href))).toEqual(new Set([`${BASE}/files/daten.txt`]));
  });

  test("alles andere: Dateiinfo mit Download, ohne Kommentare oder Status", async () => {
    const { calls } = serve({
      asset: sharedAsset({
        name: "Paket",
        type: "other",
        version: { file: { path: "Höhe#1?.zip", size: 2048, mime: "application/zip" } },
      }),
    });
    await open("Paket");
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

  test("Bild: imageSize liest die Größe der DTO", () => {
    const version = toViewerVersion(dto({ image: { width: 400, height: 300 } }));
    expect(imageSize(version)).toEqual({ width: 400, height: 300 });
    expect(version.files).toEqual([
      { path: "hull.png", size: 2048, mime: "image/png", role: "main" },
    ]);
    expect(version.number).toBe(2);
  });

  test("Modell: modelStats liest Dreiecke und Größe, mit und ohne fromPreview", () => {
    const direct = toViewerVersion(
      dto({ model: { triangles: 12, size: [2, 1, 0.5], fromPreview: false } }),
    );
    expect(modelStats(direct)).toEqual({ triangles: 12, size: [2, 1, 0.5], fromPreview: false });
    const preview = toViewerVersion(dto({ model: { triangles: 8, fromPreview: true } }));
    expect(modelStats(preview)).toEqual({ triangles: 8, size: undefined, fromPreview: true });
  });

  test("OBJ: Ausrichtung und Einheit der DTO landen in metadata.model; die Maße (schon in Metern) bleiben", () => {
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

  test("Text und fehlende Werte: undefined bzw. leere Kennzahlen", () => {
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

  test("guestSource: Adressen je Segment kodiert, Verzeichnis mit /, Renditions aus der DTO", async () => {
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

describe("ungültige Links und Fehler", () => {
  const INVALID = "This link is not valid (anymore)";

  test("unbekanntes Token: die Fehlerseite ohne Grund und ohne Wiederholen", async () => {
    const { calls } = serve(image());
    renderApp("/s/unsinn");
    expect(await screen.findByRole("heading", { name: INVALID, level: 1 })).toBeTruthy();
    expect(
      screen.getByText("It has expired or was revoked. Ask the person who sent it for a new one."),
    ).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    expect(calls.map((c) => c.route)).toEqual(["GET /shared/unsinn"]);
  });

  test("widerrufen und abgelaufen sehen gleich aus (beides eine 404 not_found)", async () => {
    serve();
    renderApp(`/s/${TOKEN}`);
    await screen.findByRole("heading", { name: INVALID });
    const revoked = document.body.innerHTML;
    cleanup();
    serve();
    renderApp("/s/anderes-token");
    await screen.findByRole("heading", { name: INVALID });
    expect(document.body.innerHTML).toBe(revoked);
  });

  test("ein 5xx zeigt die Fehlermeldung mit „Erneut versuchen“, das dann lädt", async () => {
    const { state } = serve(image(), { failing: [`GET /shared/${TOKEN}`] });
    renderApp(`/s/${TOKEN}`);
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByRole("heading", { name: INVALID })).toBeNull();
    state.failing = [];
    fireEvent.click(retry);
    expect(await screen.findByRole("heading", { name: "Hull", level: 1 })).toBeTruthy();
  });

  test("ein Netzfehler zeigt die Fehlermeldung mit „Erneut versuchen“", async () => {
    serve(image(), { offline: [`GET /shared/${TOKEN}`] });
    renderApp(`/s/${TOKEN}`);
    expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: INVALID })).toBeNull();
  });

  test("nach einem Widerruf zeigt das Nachladen die Fehlerseite, obwohl schon Daten da waren", async () => {
    const { state } = serve(image());
    const router = await open();
    await waitFor(() => expect(document.querySelector("img")).not.toBeNull());
    state.shared = {};
    await refetchOnce(router.options.context.queryClient);
    expect(await screen.findByRole("heading", { name: INVALID })).toBeTruthy();
    expect(document.querySelector("img")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  test("ein Netzfehler beim Nachladen lässt die Seite stehen", async () => {
    const { state } = serve(image());
    const router = await open();
    state.offline = [`GET /shared/${TOKEN}`];
    await refetchOnce(router.options.context.queryClient);
    expect(screen.getByRole("heading", { name: "Hull", level: 1 })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: INVALID })).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
});

test("deutsch: Stand, Gültig bis, Herunterladen und die Fehlerseite", async () => {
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
    renderApp("/s/weg");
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

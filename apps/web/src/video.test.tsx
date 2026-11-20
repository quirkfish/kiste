import type { VersionFile } from "@kiste/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { pickViewer, Viewer, type ViewerProps } from "@/components/asset-detail/viewer";
import FileInfoViewer from "@/components/asset-detail/viewers/file-info-viewer";
import { FRAME_SECONDS, isVideo } from "@/lib/video";
import { hit, version } from "./test-utils";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const videoFile = (path: string, mime: string): VersionFile => ({
  path,
  mime,
  size: 2048,
  role: "main",
  sha256: path.padEnd(64, "0"),
});

describe("Video-Viewer", () => {
  const ASSET = hit("space-boys", "Intro", { type: "video" });
  const clip = version(ASSET.id, 2, { files: [videoFile("intro cut.mp4", "video/mp4")] });

  function show(props: ViewerProps) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={client}>
        <Viewer {...props} />
      </QueryClientProvider>,
    );
  }
  const player = () => document.querySelector("video") as HTMLVideoElement;

  test("isVideo: nach MIME-Typ oder Asset-Typ, nicht nach anderen Dateien", () => {
    expect(isVideo({ type: "other" }, { files: [videoFile("a.webm", "video/webm")] })).toBe(true);
    expect(
      isVideo({ type: "video" }, { files: [videoFile("a.bin", "application/octet-stream")] }),
    ).toBe(true);
    expect(isVideo({ type: "image" }, { files: [videoFile("a.png", "image/png")] })).toBe(false);
    expect(isVideo({ type: "video" }, { files: [] })).toBe(false);
    expect(pickViewer({ asset: ASSET, version: clip })).not.toBe(FileInfoViewer);
  });

  test("Player mit der Adresse der Datei, Einzelbild-Schritte halten an und bleiben in der Datei", async () => {
    show({ asset: ASSET, version: clip });
    const region = await screen.findByRole("region", { name: "Video player" });
    const url = `/api/v1/assets/${ASSET.id}/versions/2/files/intro%20cut.mp4`;
    expect(player().getAttribute("src")).toBe(url);
    expect(player().hasAttribute("controls")).toBe(true);
    expect(within(region).getByRole("link", { name: "Download" }).getAttribute("href")).toBe(url);

    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    Object.defineProperty(player(), "duration", { value: 1, configurable: true });
    fireEvent.click(within(region).getByRole("button", { name: "One frame forward" }));
    expect(pause).toHaveBeenCalled();
    expect(player().currentTime).toBeCloseTo(FRAME_SECONDS);
    fireEvent.click(within(region).getByRole("button", { name: "One frame back" }));
    fireEvent.click(within(region).getByRole("button", { name: "One frame back" }));
    expect(player().currentTime).toBe(0);
  });

  test("kann der Browser die Datei nicht abspielen, Hinweis und Dateiinfo statt Player", async () => {
    show({ asset: ASSET, version: clip });
    await screen.findByRole("region", { name: "Video player" });
    fireEvent.error(player());
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Video player" })).toBeNull();
  });
});

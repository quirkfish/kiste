import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Viewer } from "@/components/asset-detail/viewer";
import { hit, version } from "./test-utils";

// The image viewer's chunk cannot be loaded (stale deployment, network gone).
vi.mock("@/components/asset-detail/viewers/image-viewer", () => {
  throw new Error("Failed to fetch dynamically imported module");
});

afterEach(cleanup);

test("if a viewer's chunk fails to load, the file info with download appears instead of an empty area", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const asset = hit("moonbase", "Hull");
  render(
    <>
      <h1>Hull</h1>
      <Viewer
        asset={asset}
        version={version(asset.id, 1, {
          files: [
            {
              path: "hull.png",
              sha256: "a".repeat(64),
              role: "main",
              size: 2048,
              mime: "image/png",
            },
          ],
        })}
      />
    </>,
  );

  expect((await screen.findByRole("alert")).textContent).toContain(
    "The preview could not be shown",
  );
  expect(screen.getByRole("heading", { name: "Hull" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Download" }).getAttribute("href")).toBe(
    `/api/v1/assets/${asset.id}/versions/1/files/hull.png`,
  );
  expect(log).toHaveBeenCalled();
});

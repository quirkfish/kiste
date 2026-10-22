import type { RenditionList, Version } from "@kiste/api";
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import { previousVersion, supersededBy } from "./lib/version-checks";
import { fakeServer, hit, project, renderApp, version } from "./test-utils";

const SPACE = project("space-boys", { name: "Space Boys" });
const GUN = hit("space-boys", "Gun", { type: "model", currentVersion: 2, status: "draft" });
const THUMB = "e".repeat(64);

const V1 = version(GUN.id, 1, {
  status: "review",
  metadata: {
    checks: [
      { name: "triangles", pass: true },
      { name: "scale", pass: false },
      { name: "uv", pass: true },
      { name: "legacy", pass: true },
    ],
  },
});
const V2 = version(GUN.id, 2, {
  metadata: {
    farbe: "grau",
    checks: [
      {
        name: "triangles",
        pass: true,
        value: 1840,
        detail: "Budget 2000",
        rendition: "thumb-1024",
      },
      { name: "scale", pass: true, value: "1.0 m" },
      { name: "uv", pass: false, detail: "<b>Inseln</b> überlappen" },
      { name: "normals", pass: false, rendition: "preview-glb" },
    ],
  },
});
const RENDITIONS: Record<string, RenditionList> = {
  [`${GUN.id}/2`]: {
    status: "done",
    items: [
      { kind: "thumb-1024", sha256: THUMB, source: "generated", size: 900, mime: "image/webp" },
    ],
  },
};

function server(versions: Version[], asset = GUN) {
  return fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [asset],
    versions: { [asset.id]: versions },
    renditions: RENDITIONS,
  });
}

afterEach(cleanup);

async function detail(path: string) {
  renderApp(path);
  const page = within(await screen.findByRole("main"));
  await page.findByRole("region", { name: "Versions" });
  return page;
}

describe("Panel „Selbstprüfung“", () => {
  test("Zusammenfassung, Liste mit Status, Wert, Detail und Beleg; Vergleich zur Vorversion", async () => {
    server([V1, V2]);
    const page = await detail("/p/space-boys/a/gun");
    const panel = within(await page.findByRole("region", { name: "Self-check" }));
    expect(panel.getByText("2 of 4 passed")).toBeTruthy();
    expect(
      panel.getByText(
        "Compared with version 1: 1 newly passed · 1 newly failed · 1 new · 1 dropped",
      ),
    ).toBeTruthy();

    const rows = panel.getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^Passed:triangles1840Budget 2000/),
      expect.stringMatching(/^Passed:scale1\.0 mnewly passed$/),
      // Das Detail ist Text, nie HTML.
      "Failed:uvnewly failed<b>Inseln</b> überlappen",
      expect.stringMatching(/^Failed:normalsnew/),
      // Entfallen: nur in der Vorversion, am Ende.
      "legacydropped",
    ]);
    const [triangles, , , normals] = rows.map((row) => within(row));
    // Beleg-Rendition: ein Bild als Vorschau, verlinkt; eine fehlende nur mit Namen.
    const link = await triangles?.findByRole("link", { name: "Evidence: thumb-1024" });
    expect(link?.getAttribute("href")).toBe(`/api/v1/blobs/${THUMB}`);
    // Die Vorschau ist Schmuck im Link (der Text benennt ihn).
    expect(link?.querySelector("img")?.getAttribute("src")).toBe(`/api/v1/blobs/${THUMB}`);
    expect(normals?.getByText("Evidence: preview-glb (not available)")).toBeTruthy();
    expect(document.querySelector("b")).toBeNull();

    // Badge in der Versionsliste je Version.
    const versions = within(page.getByRole("region", { name: "Versions" }));
    const [second, first] = versions.getAllByRole("listitem").map((li) => within(li));
    expect(second?.getByText("Self-check: 2 of 4 passed")).toBeTruthy();
    expect(first?.getByText("Self-check: 3 of 4 passed")).toBeTruthy();
    // Der erste Test lädt die Routen-Chunks kalt.
  }, 30_000);

  test("ohne Checks in der Vorversion kein Vergleich; ohne Checks kein Panel und kein Badge", async () => {
    server([version(GUN.id, 1), V2]);
    let page = await detail("/p/space-boys/a/gun");
    const panel = within(await page.findByRole("region", { name: "Self-check" }));
    expect(panel.queryByText(/Compared with/)).toBeNull();
    expect(panel.queryByText("newly passed")).toBeNull();
    cleanup();

    server([version(GUN.id, 1), version(GUN.id, 2, { metadata: { checks: [] } })]);
    page = await detail("/p/space-boys/a/gun");
    await page.findByRole("region", { name: "Metadata" });
    expect(page.queryByRole("region", { name: "Self-check" })).toBeNull();
    expect(page.queryByText(/Self-check:/)).toBeNull();
  });
});

describe("„überholt“", () => {
  const ASSET = hit("space-boys", "Turm", { currentVersion: 5, status: "draft" });
  const VERSIONS = [
    version(ASSET.id, 1, { status: "approved" }),
    version(ASSET.id, 2, { status: "rejected" }),
    version(ASSET.id, 3, { status: "draft" }),
    version(ASSET.id, 4, { status: "review" }),
    version(ASSET.id, 5, { status: "draft" }),
  ];

  test("an nicht aktuellen Zwischenständen (draft, review), nicht an freigegebenen/verworfenen, nicht an der aktuellen; auch im Kopf", async () => {
    server(VERSIONS, ASSET);
    const page = await detail("/p/space-boys/a/turm?v=3");
    const versions = within(page.getByRole("region", { name: "Versions" }));
    const items = versions.getAllByRole("listitem");
    const text = (n: number) =>
      items.find((li) => within(li).queryByRole("link", { name: `Version ${n}` }))?.textContent;
    expect(text(5)).not.toContain("superseded");
    expect(text(4)).toContain("superseded by v5");
    expect(text(3)).toContain("superseded by v5");
    expect(text(2)).not.toContain("superseded");
    expect(text(1)).not.toContain("superseded");
    // Kopf: Status der angezeigten Version mit dem Zusatz.
    const header = within(page.getByRole("banner"));
    expect(header.getByText("superseded by v5")).toBeTruthy();
  });

  test("supersededBy: nur Zwischenstände älter als die aktuelle, nur bei Assets", () => {
    const asset = { kind: "asset", currentVersion: 3 };
    expect(supersededBy(asset, { number: 1, status: "draft" })).toBe(3);
    expect(supersededBy(asset, { number: 2, status: "review" })).toBe(3);
    expect(supersededBy(asset, { number: 1, status: "approved" })).toBeUndefined();
    expect(supersededBy(asset, { number: 1, status: "rejected" })).toBeUndefined();
    expect(supersededBy(asset, { number: 3, status: "draft" })).toBeUndefined();
    // Neuer als die aktuelle (eine ältere wurde wieder aktuell): nicht abgelöst.
    expect(supersededBy(asset, { number: 4, status: "draft" })).toBeUndefined();
    expect(
      supersededBy({ kind: "candidate_set", currentVersion: 3 }, { number: 1, status: "draft" }),
    ).toBeUndefined();
    expect(
      supersededBy({ kind: "asset", currentVersion: null }, { number: 1, status: "draft" }),
    ).toBeUndefined();
  });

  test("previousVersion: die nächstkleinere Nummer, auch mit Lücken", () => {
    const list = [{ number: 1 }, { number: 4 }, { number: 2 }];
    expect(previousVersion(list, 4)).toEqual({ number: 2 });
    expect(previousVersion(list, 2)).toEqual({ number: 1 });
    expect(previousVersion(list, 1)).toBeUndefined();
  });
});

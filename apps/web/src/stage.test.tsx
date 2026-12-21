// The stage (ADR 0029, section 5): the `Stage` component carries the class `stage`, which reassigns the tokens in
// `index.css` (`colors.test.ts` checks the values); image, 3D, video, audio and sprite sit on it, text and file info do not.
import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, expect, test } from "vitest";
import { Button } from "@/components/ui/button";
import { Stage } from "@/components/ui/stage";

afterEach(cleanup);

const read = (file: string) => readFileSync(join(import.meta.dirname, file), "utf8");

test("Stage: carries the stage class, radius and surface, and passes on ref, role and classes", () => {
  const ref = createRef<HTMLDivElement>();
  render(
    <Stage ref={ref} role="application" tabIndex={0} aria-label="Stage" className="h-40">
      <Button>Zoom</Button>
    </Stage>,
  );
  const stage = screen.getByRole("application", { name: "Stage" });
  expect(ref.current).toBe(stage);
  expect(stage.dataset.slot).toBe("stage");
  expect(stage.classList).toContain("stage");
  expect(stage.classList).toContain("bg-stage");
  expect(stage.classList).toContain("rounded-tile");
  expect(stage.classList).toContain("h-40");
  // The focus ring sits inside the edge, in the stage's ring colour (`--ring` is `stage-ring` there).
  expect(stage.className).toContain("focus-visible:outline-ring");
  // `outline-none` sets the style to `none`; without `outline-solid` the ring would have a width but no stroke.
  expect(stage.className).toContain("focus-visible:outline-solid");
  expect(stage.className).toContain("focus-visible:-outline-offset-3");
  // Components inside get no variant of their own: they read the reassigned tokens.
  expect(screen.getByRole("button", { name: "Zoom" }).closest(".stage")).toBe(stage);
});

test("Stage with asChild: the child carries the stage; the caller's own surface replaces the stage's", () => {
  render(
    <Stage asChild className="bg-white">
      <section aria-label="Audio" />
    </Stage>,
  );
  const section = screen.getByRole("region", { name: "Audio" });
  expect(section.classList).toContain("stage");
  expect(section.classList).toContain("bg-white");
  expect(section.classList).not.toContain("bg-stage");
});

test("index.css: `.stage` reassigns the tokens, the dark variant applies on the stage", () => {
  const css = read("index.css");
  expect(css).toMatch(/^\.stage\s*{[^}]*--foreground: var\(--stage-foreground\);/m);
  expect(css).toMatch(/^\.stage\s*{[^}]*--ring: var\(--stage-ring\);/m);
  expect(css).toMatch(/^\.stage\s*{[^}]*color-scheme: dark;/m);
  expect(css).toContain("@custom-variant dark (&:is(.dark *, .stage, .stage *));");
});

/** All source files under `components/`, path relative to `src`. */
function components(dir = join(import.meta.dirname, "components")): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return components(path);
    // Paths with `/` on every platform, as the allow list writes them.
    return /\.tsx?$/.test(entry.name)
      ? [path.slice(import.meta.dirname.length + 1).replaceAll(sep, "/")]
      : [];
  });
}

/**
 * Allowed: the stage itself, the “Dark” swatch of the sprite player's background choice (shows the stage colour as a
 * choice, 16 px), and the translucent dimming behind dialogs and sheets (`bg-black/40`). The filmstrip surface
 * (`stage-film`) is set by `Stage` itself (`surface="film"`, ADR 0029, section 5). The yellow favorite mark
 * (`bg-stage-favorite`) is not a dark surface; the pattern does not count it.
 */
const ALLOWED = [
  "components/ui/stage.tsx: bg-stage",
  "components/ui/stage.tsx: bg-stage-film",
  "components/sprite/sprite-player.tsx: bg-stage",
];

test("dark surfaces come only from Stage: no ad-hoc dark backgrounds under components/", () => {
  const found = components().flatMap((file) =>
    [
      ...read(file).matchAll(
        /\bbg-(?:stage(?!-favorite)[\w-]*|black|neutral-\d+|zinc-\d+|gray-\d+|slate-\d+|stone-\d+|\[#[^\]]*\])(?!\/)/g,
      ),
    ].map((m) => `${file}: ${m[0]}`),
  );
  expect(found.filter((finding) => !ALLOWED.includes(finding))).toEqual([]);
  // The pattern finds the allowed places, so it really searches.
  expect(found.filter((finding) => ALLOWED.includes(finding)).sort()).toEqual([...ALLOWED].sort());
  // Text and file info stay a reading surface in the shell.
  for (const file of [
    "components/asset-detail/viewers/text-viewer.tsx",
    "components/asset-detail/viewers/file-info-viewer.tsx",
  ]) {
    expect(read(file), file).not.toContain("<Stage");
  }
});

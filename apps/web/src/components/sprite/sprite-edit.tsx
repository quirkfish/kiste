// Adding a grid (`metadata.spritesheet`) after the fact from the viewer. A context like `PinsProvider`: the detail page
// and a candidate's single view provide it, the lazily loaded image viewer reads it. Without a provider (guest page,
// comparison, preview) there is no editing.
import type { Asset, Candidate, Version } from "@quirkfish/kiste-api";
import { unwrap } from "@quirkfish/kiste-api";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, use } from "react";
import { client } from "@/api";
import { applyVersions } from "@/components/asset-detail/version-cache";
import { useCan } from "@/lib/can";
import { isSheetImage, type SpriteSheet } from "@/lib/sprite-sheet";

export type SpriteEditing = {
  /** May save (editor role); without it a grid can only be tried out. */
  canSave: boolean;
  /** Sets the grid of the shown version or candidate; `null` removes it. */
  save: (sheet: SpriteSheet | null) => Promise<void>;
  /** Only in a candidate set: sets the grid for all image candidates (`count` of them). */
  saveAll?: (sheet: SpriteSheet) => Promise<void>;
  count?: number;
};

const Editing = createContext<SpriteEditing | null>(null);

/** What the viewer may add; `null` without a provider. */
export const useSpriteEdit = () => use(Editing);

/**
 * Provides grid editing for the shown version (`shown`); with `candidates` (candidate set) also "Apply to all
 * candidates". Saves via `PATCH /assets/{id}/versions/{n}` with `spritesheet` (other metadata stays); the responses go
 * straight into the version and candidate caches so the flipbook appears without a reload, then everything refreshes
 * in the background.
 */
export function SpriteEditProvider({
  asset,
  shown,
  candidates,
  children,
}: {
  asset: Asset;
  shown: { number: number } | undefined;
  candidates?: readonly Candidate[];
  children: ReactNode;
}) {
  const queryClient = useQueryClient();
  const canSave = useCan(asset.projectSlug, "write");

  const patch = async (number: number, sheet: SpriteSheet | null) =>
    unwrap(
      await client.api.PATCH("/assets/{id}/versions/{n}", {
        params: { path: { id: asset.id, n: number } },
        body: { spritesheet: sheet },
      }),
    );

  async function saveTo(sheet: SpriteSheet | null, list: readonly { number: number }[]) {
    const done: Version[] = [];
    try {
      // One after another: a set has up to a few hundred candidates, which should not flood the server.
      for (const { number } of list) done.push(await patch(number, sheet));
    } finally {
      applyVersions(queryClient, asset.id, done);
    }
  }

  const images = candidates?.filter(isSheetImage) ?? [];
  const value: SpriteEditing | null = shown
    ? {
        canSave,
        save: (sheet) => saveTo(sheet, [shown]),
        ...(images.length > 1
          ? { saveAll: (sheet) => saveTo(sheet, images), count: images.length }
          : {}),
      }
    : null;
  return <Editing value={value}>{children}</Editing>;
}

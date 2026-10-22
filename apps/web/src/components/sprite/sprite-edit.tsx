// Nachtragen eines Rasters (`metadata.spritesheet`) aus dem Viewer. Wie `PinsProvider` ein Kontext: Die Detailseite und
// die Einzelansicht eines Kandidaten stellen ihn, der lazy geladene Bild-Viewer liest ihn. Ohne Provider (Gastseite,
// Vergleich, Finale, Vorschau) gibt es kein Nachtragen.
import type { Asset, Candidate, CandidateSetDetail, Version } from "@kiste/api";
import { unwrap } from "@kiste/api";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, use } from "react";
import { ASSETS_KEY, candidateSetQuery, client, versionQuery, versionsQuery } from "@/api";
import { useCan } from "@/lib/can";
import { isSheetImage, type SpriteSheet } from "@/lib/sprite-sheet";

export type SpriteEditing = {
  /** Darf speichern (Rolle Bearbeiter); ohne lässt sich ein Raster nur ausprobieren. */
  canSave: boolean;
  /** Setzt das Raster der gezeigten Version bzw. des gezeigten Kandidaten; `null` entfernt es. */
  save: (sheet: SpriteSheet | null) => Promise<void>;
  /** Nur in einem Kandidaten-Set: setzt das Raster für alle Bild-Kandidaten (`count` viele). */
  saveAll?: (sheet: SpriteSheet) => Promise<void>;
  count?: number;
};

const Editing = createContext<SpriteEditing | null>(null);

/** Was der Viewer nachtragen darf; `null` ohne Provider. */
export const useSpriteEdit = () => use(Editing);

/**
 * Stellt das Nachtragen für die gezeigte Version (`shown`) bereit; mit `candidates` (Kandidaten-Set) auch „für alle
 * Kandidaten übernehmen“. Gespeichert wird über `PATCH /assets/{id}/versions/{n}` mit `spritesheet` (die übrigen
 * Metadaten bleiben); die Antworten landen sofort in den Caches von Versionen und Kandidaten, damit das Flipbook ohne
 * Neuladen erscheint, danach frischt alles im Hintergrund auf.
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

  function apply(updated: Version[]) {
    const byNumber = new Map(updated.map((version) => [version.number, version]));
    queryClient.setQueryData<Version[]>(versionsQuery(asset.id).queryKey, (list) =>
      list?.map((version) => byNumber.get(version.number) ?? version),
    );
    for (const version of updated) {
      queryClient.setQueryData(versionQuery(asset.id, version.number).queryKey, version);
    }
    queryClient.setQueryData<CandidateSetDetail>(candidateSetQuery(asset.id).queryKey, (detail) =>
      detail
        ? {
            ...detail,
            candidates: detail.candidates.map((candidate) => {
              const version = byNumber.get(candidate.number);
              return version ? { ...candidate, metadata: version.metadata } : candidate;
            }),
          }
        : detail,
    );
    void queryClient.invalidateQueries({ queryKey: ASSETS_KEY });
  }

  async function saveTo(sheet: SpriteSheet | null, list: readonly { number: number }[]) {
    const done: Version[] = [];
    try {
      // Nacheinander: Ein Set hat bis zu einigen hundert Kandidaten, das soll den Server nicht fluten.
      for (const { number } of list) done.push(await patch(number, sheet));
    } finally {
      apply(done);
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

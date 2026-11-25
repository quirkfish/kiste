import type { SearchHit } from "@kiste/api";
import { KisteApiError, unwrap } from "@kiste/api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DownloadIcon, Trash2Icon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ASSETS_KEY, client, fileUrl, versionQuery } from "@/api";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import { useCan } from "@/lib/can";
import { mainFile } from "@/lib/version-info";

/** So viele Namen nennt die Leiste, bevor sie „und n weitere“ sagt. */
const NAMES_SHOWN = 3;

/**
 * Die Auswahlleiste am unteren Rand: „n ausgewählt“, die Namen, **Referenz kopieren** (eine Zeile `projekt/asset` je Eintrag)
 * und **Herunterladen** (die Hauptdatei, nur bei einem Asset; ein Set hat keine). „Vergleichen“ gehört nicht dazu. Am Handy
 * (unter `lg`) ist es die Fußleiste: über die ganze Breite, am Rand der Fläche und um den Home-Balken gepolstert
 * (`env(safe-area-inset-bottom)`).
 */
export function SelectionBar({
  selection,
  onClear,
}: {
  selection: readonly SearchHit[];
  onClear: () => void;
}) {
  const { t } = useTranslation();
  const single = selection.length === 1 ? selection[0] : undefined;
  const downloadable = single?.kind === "asset" && single.currentVersion !== null;
  // Die Version kennt die Datei; die Abfrage teilt der Cache mit der Vorschau.
  const version = useQuery({
    ...versionQuery(single?.id ?? "", single?.currentVersion ?? 0),
    enabled: downloadable,
  });
  const file = version.data && mainFile(version.data);
  // In den Papierkorb (ADR 0024): nur, wenn alles aus einem Projekt stammt, in dem die Person Bearbeiter ist.
  const project = selection[0]?.projectSlug ?? "";
  const mayTrash =
    useCan(project, "write") &&
    selection.every((hit) => hit.projectSlug === project && !hit.deletedAt);
  const queryClient = useQueryClient();
  const trash = useMutation({
    mutationFn: async (hits: readonly SearchHit[]) => {
      let inGame = 0;
      for (const hit of hits) {
        try {
          unwrap(await client.api.POST("/assets/{id}/trash", { params: { path: { id: hit.id } } }));
        } catch (err) {
          if (err instanceof KisteApiError && err.code === "in_game") inGame++;
          else throw err;
        }
      }
      return { trashed: hits.length - inGame, inGame };
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ASSETS_KEY }),
    onSuccess: (result) => {
      if (result.inGame === 0) onClear();
    },
  });
  const refs = selection.map((hit) => hit.ref).join("\n");
  const names = selection.slice(0, NAMES_SHOWN).map((hit) => hit.name);
  if (selection.length > NAMES_SHOWN) {
    names.push(t("library.selection.more", { count: selection.length - NAMES_SHOWN }));
  }

  return (
    <section
      aria-label={t("library.selection.label")}
      className="sticky bottom-2 z-10 mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border bg-card p-2 shadow-lg max-lg:-bottom-[max(1rem,env(safe-area-inset-bottom))] max-lg:-mx-4 max-lg:-mb-[max(1rem,env(safe-area-inset-bottom))] max-lg:rounded-none max-lg:border-x-0 max-lg:border-b-0 max-lg:px-4 max-lg:pt-3 max-lg:pb-[max(0.75rem,env(safe-area-inset-bottom))]"
    >
      <span className="rounded-full bg-signal px-3 py-1 font-semibold text-signal-foreground text-sm">
        {t("library.selection.count", { count: selection.length })}
      </span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground text-sm">
        {names.join(", ")}
      </span>
      <div className="ml-auto flex flex-wrap items-center gap-2 max-lg:w-full max-lg:justify-between max-lg:gap-1.5">
        <CopyButton text={refs} label={t("library.selection.copy")} size="sm">
          {t("library.selection.copy")}
        </CopyButton>
        {file && single ? (
          <Button asChild variant="outline" size="sm">
            <a href={fileUrl(single.id, version.data.number, file.path)} download>
              <DownloadIcon />
              {t("library.selection.download")}
            </a>
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            // `aria-disabled` statt `disabled`: Der Fokus bleibt, und der Hinweis ist für alle lesbar.
            aria-disabled
            title={t("library.selection.downloadHint")}
          >
            <DownloadIcon />
            {t("library.selection.download")}
          </Button>
        )}
        {mayTrash && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={trash.isPending}
            onClick={() => trash.mutate(selection)}
          >
            <Trash2Icon />
            {t("trash.move")}
          </Button>
        )}
        {trash.data && trash.data.inGame > 0 && (
          <span role="status" className="text-muted-foreground text-sm">
            {t("trash.bulkInGame", { count: trash.data.inGame })}
          </span>
        )}
        <Button type="button" variant="ghost" size="sm" onClick={onClear}>
          {t("library.selection.clear")}
        </Button>
      </div>
    </section>
  );
}

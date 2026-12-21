import type { SearchHit } from "@quirkfish/kiste-api";
import { KisteApiError, unwrap } from "@quirkfish/kiste-api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DownloadIcon, Trash2Icon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ASSETS_KEY, client, fileUrl, versionQuery } from "@/api";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import { useCan } from "@/lib/can";
import { mainFile } from "@/lib/version-info";

/** How many names the bar lists before it says "and n more". */
const NAMES_SHOWN = 3;

/**
 * The selection bar at the bottom: "n selected", the names, **Copy reference** (one `project/asset` line per entry) and
 * **Download** (the main file, only for a single asset; a set has none). "Compare" is not part of it. On phones (below
 * `lg`) it is the footer bar: full width, at the edge of the surface and padded around the home indicator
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
  // The version knows the file; the query shares its cache with the preview.
  const version = useQuery({
    ...versionQuery(single?.id ?? "", single?.currentVersion ?? 0),
    enabled: downloadable,
  });
  const file = version.data && mainFile(version.data);
  // Move to trash (ADR 0024): only when everything comes from one project in which the person is an editor.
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
            // `aria-disabled` instead of `disabled`: focus stays, and the hint is readable for everyone.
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

import { type Asset, unwrap } from "@kiste/api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ArchiveRestoreIcon, Trash2Icon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ASSETS_KEY, client } from "@/api";
import { useAssetUpdate } from "@/components/asset-detail/use-asset-update";
import { FormError } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { useCan } from "@/lib/can";

/** In den Papierkorb legen (ADR 0024); ein Asset im Spiel meldet der Server mit `in_game`. */
export function useTrash(asset: Asset) {
  const update = useAssetUpdate();
  return useMutation({
    mutationFn: async () =>
      unwrap(await client.api.POST("/assets/{id}/trash", { params: { path: { id: asset.id } } })),
    onSuccess: update,
  });
}

/** In den Papierkorb legen (ab Bearbeiter, ADR 0024); ein Asset im Spiel meldet der Server mit `in_game`. */
export function TrashButton({ asset, label }: { asset: Asset; label?: string }) {
  const { t } = useTranslation();
  const mayWrite = useCan(asset.projectSlug, "write");
  const trash = useTrash(asset);
  if (!mayWrite || asset.deletedAt) return null;
  return (
    <>
      <Button variant="outline" disabled={trash.isPending} onClick={() => trash.mutate()}>
        <Trash2Icon />
        {label ?? t("trash.move")}
      </Button>
      <FormError error={trash.error} scope="trash" />
    </>
  );
}

/**
 * Hinweis oben am Asset: im Papierkorb (mit Zurückholen und, für Projekt-Admins, endgültigem Löschen) oder ein
 * Löschvorschlag (mit In-den-Papierkorb und Verwerfen). Sonst nichts.
 */
export function TrashNotice({ asset }: { asset: Asset }) {
  const { t } = useTranslation();
  const update = useAssetUpdate();
  const mayWrite = useCan(asset.projectSlug, "write");
  const params = { params: { path: { id: asset.id } } };
  const restore = useMutation({
    mutationFn: async () => unwrap(await client.api.POST("/assets/{id}/restore", params)),
    onSuccess: update,
  });
  const dismiss = useMutation({
    mutationFn: async () =>
      unwrap(await client.api.DELETE("/assets/{id}/deletion-suggestion", params)),
    onSuccess: update,
  });

  if (asset.deletedAt) {
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
        <Trash2Icon className="size-4 text-destructive" aria-hidden />
        <span className="flex-1">{t("trash.notice")}</span>
        {mayWrite && (
          <Button
            size="sm"
            variant="outline"
            disabled={restore.isPending}
            onClick={() => restore.mutate()}
          >
            <ArchiveRestoreIcon />
            {t("trash.restore")}
          </Button>
        )}
        <PurgeDialog asset={asset} />
        <FormError error={restore.error} scope="trash" />
      </div>
    );
  }
  const suggestion = asset.deletionSuggestion;
  if (!suggestion) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-amber-400/50 bg-amber-50 p-3 text-sm dark:bg-amber-500/10">
      <span className="flex-1">
        {t("trash.suggested", { by: suggestion.by?.name ?? t("trash.admin") })}
        {suggestion.reason && <span className="text-muted-foreground"> – {suggestion.reason}</span>}
      </span>
      {mayWrite && (
        <>
          <TrashButton asset={asset} label={t("trash.accept")} />
          <Button
            size="sm"
            variant="ghost"
            disabled={dismiss.isPending}
            onClick={() => dismiss.mutate()}
          >
            {t("trash.dismiss")}
          </Button>
          <FormError error={dismiss.error} scope="trash" />
        </>
      )}
    </div>
  );
}

/** Endgültig löschen vor Ablauf der Frist: nur Projekt-Admins, mit Bestätigung; danach zurück zur Bibliothek. */
export function PurgeDialog({ asset }: { asset: Asset }) {
  const { t } = useTranslation();
  const mayManage = useCan(asset.projectSlug, "manage");
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const purge = useMutation({
    mutationFn: async () =>
      unwrap(await client.api.DELETE("/assets/{id}", { params: { path: { id: asset.id } } })),
    onSuccess: async () => {
      void queryClient.invalidateQueries({ queryKey: ASSETS_KEY });
      await navigate({ to: "/p/$project", params: { project: asset.projectSlug } });
    },
  });
  if (!mayManage) return null;
  return (
    <Dialog onOpenChange={() => purge.reset()}>
      <DialogTrigger asChild>
        <Button size="sm" variant="destructive">
          <Trash2Icon />
          {t("trash.purge.open")}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("trash.purge.title", { name: asset.name })}</DialogTitle>
          <DialogDescription>{t("trash.purge.description")}</DialogDescription>
        </DialogHeader>
        <FormError error={purge.error} scope="trash" />
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t("common.cancel")}
            </Button>
          </DialogClose>
          <Button variant="destructive" disabled={purge.isPending} onClick={() => purge.mutate()}>
            {t("trash.purge.submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

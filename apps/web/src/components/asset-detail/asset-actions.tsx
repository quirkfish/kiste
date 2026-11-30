import { type Asset, unwrap } from "@kiste/api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { assetQuery, client, meQuery, projectsQuery } from "@/api";
import { useAssetUpdate } from "@/components/asset-detail/use-asset-update";
import { FormError, SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { can, useCan } from "@/lib/can";

/** Archivieren bzw. wiederherstellen, je nachdem, ob das Asset archiviert ist. */
export function useArchive(asset: Asset) {
  const update = useAssetUpdate();
  const archived = asset.archivedAt !== null;
  return useMutation({
    mutationFn: async () => {
      const params = { params: { path: { id: asset.id } } };
      return unwrap(
        archived
          ? await client.api.POST("/assets/{id}/unarchive", params)
          : await client.api.POST("/assets/{id}/archive", params),
      );
    },
    onSuccess: update,
  });
}

/**
 * Dialog zur Wahl des Zielprojekts; danach liegt das Asset unter einer neuen Adresse (der Slug kann sich ändern). Ein
 * Kandidaten-Set öffnet sich danach im Kontaktabzug. Verschieben darf nur der Projekt-Admin der Quelle (und globale
 * Admins); Ziele sind die aktiven anderen Projekte, in denen die Person mindestens Bearbeiter ist. Den Dialog öffnet der
 * Aufrufer mit `open` und `onOpenChange` (das Menü „…“ von Asset- und Set-Seite); einen eigenen Knopf gibt es nicht.
 */
export function MoveDialog({
  asset,
  open,
  onOpenChange,
}: {
  asset: Asset;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const [target, setTarget] = useState<string>();
  const projects = useQuery(projectsQuery);
  const isAdmin = useQuery(meQuery).data?.isAdmin ?? false;
  const mayManage = useCan(asset.projectSlug, "manage");
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const update = useAssetUpdate();
  const targets =
    projects.data?.filter(
      (p) =>
        !p.archivedAt && p.slug !== asset.projectSlug && can({ isAdmin, role: p.role }, "write"),
    ) ?? [];
  // Titel und Erklärung nennen, was wandert: ein Asset mit Versionen oder ein Set mit Kandidaten.
  const texts = asset.kind === "candidate_set" ? "sets.move" : "assetDetail.move";
  const selected = target ?? targets[0]?.slug;

  const move = useMutation({
    mutationFn: async (project: string) =>
      unwrap(
        await client.api.POST("/assets/{id}/move", {
          params: { path: { id: asset.id } },
          body: { project },
        }),
      ),
    onSuccess: async (moved) => {
      // Die neue Adresse ist sofort bekannt; die alte würde nur noch mit 404 antworten und wird nicht mehr abgefragt.
      queryClient.setQueryData(assetQuery(moved.projectSlug, moved.slug).queryKey, moved);
      setOpen(false);
      await (moved.kind === "candidate_set"
        ? navigate({
            to: "/p/$project/sets/$set",
            params: { project: moved.projectSlug, set: moved.slug },
            search: true,
          })
        : navigate({
            to: "/p/$project/a/$asset",
            params: { project: moved.projectSlug, asset: moved.slug },
            search: true,
          }));
      update(moved);
    },
  });

  const setOpen = onOpenChange;
  // Öffnet der Aufrufer den Dialog, beginnt er ohne Wahl und Meldung.
  const { reset } = move;
  useEffect(() => {
    if (open) {
      setTarget(undefined);
      reset();
    }
  }, [open, reset]);

  if (!mayManage) return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t(`${texts}.title`)}</DialogTitle>
          <DialogDescription>{t(`${texts}.description`)}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (selected) move.mutate(selected);
          }}
        >
          {targets.length > 0 ? (
            <SelectField
              label={t("assetDetail.move.project")}
              value={selected}
              onChange={(e) => setTarget(e.target.value)}
            >
              {targets.map((project) => (
                <option key={project.id} value={project.slug}>
                  {project.name}
                </option>
              ))}
            </SelectField>
          ) : (
            <p className="text-muted-foreground text-sm">{t("assetDetail.move.noTarget")}</p>
          )}
          <FormError error={move.error} scope="assetDetail" />
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {t("common.cancel")}
              </Button>
            </DialogClose>
            <Button type="submit" disabled={!selected || move.isPending}>
              {t("assetDetail.move.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

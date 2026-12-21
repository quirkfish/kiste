import { type Asset, unwrap } from "@quirkfish/kiste-api";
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

/** Archive or restore, depending on whether the asset is archived. */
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
 * Dialog for choosing the target project; afterwards the asset lives at a new URL (the slug may change). A candidate set
 * then opens in the contact sheet. Only the source's project admin (and global admins) may move; targets are the other
 * active projects in which the person is at least editor. The caller opens the dialog with `open` and `onOpenChange`
 * (the "…" menu of the asset and set pages); there is no button of its own.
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
  // Title and explanation name what moves: an asset with versions or a set with candidates.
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
      // The new URL is known right away; the old one would only answer 404 and is no longer queried.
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
  // When the caller opens the dialog, it starts without a choice or message.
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

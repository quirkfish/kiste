import type { AssetType } from "@kiste/core";
import { unwrap } from "@quirkfish/kiste-api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trash2Icon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ASSETS_KEY, client } from "@/api";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";

/**
 * Clean up (ADR 0027): moves everything the cast shows under "No longer in game" or "Never in game", with its runs, to
 * the trash. The caller only shows this with a game sync and write permission.
 */
export function CastCleanup({
  project,
  state,
  type,
  count,
}: {
  project: string;
  state: "left_game" | "never";
  type: AssetType | undefined;
  count: number;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const queryClient = useQueryClient();
  const trash = useMutation({
    mutationFn: async () =>
      unwrap(
        await client.api.POST("/projects/{project}/cast/trash", {
          params: { path: { project } },
          body: { state, type },
        }),
      ),
    onSuccess: () => setOpen(false),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ASSETS_KEY }),
  });
  return (
    <>
      <Button variant="outline" className="w-fit" onClick={() => setOpen(true)}>
        <Trash2Icon />
        {t("cast.cleanup.open", { count })}
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) trash.reset();
        }}
        title={t(`cast.cleanup.title.${state}`, { count })}
        description={t("cast.cleanup.description")}
        confirmLabel={t("cast.cleanup.submit", { count })}
        pending={trash.isPending}
        error={trash.error}
        errorScope="trash"
        onConfirm={() => trash.mutate()}
      />
    </>
  );
}

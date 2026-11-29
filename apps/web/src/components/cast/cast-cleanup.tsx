import { unwrap } from "@kiste/api";
import type { AssetType } from "@kiste/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trash2Icon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ASSETS_KEY, client } from "@/api";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";

/**
 * Aufräumen (ADR 0027): legt alles, was die Besetzung in „Nicht mehr im Spiel“ bzw. „Nie im Spiel“ zeigt, mit seinen Läufen
 * in den Papierkorb. Der Aufrufer zeigt das nur mit Abgleich und Schreibrecht.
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

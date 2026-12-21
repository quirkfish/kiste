import { unwrap } from "@quirkfish/kiste-api";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { BookmarkIcon } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ASSETS_KEY, castQuery, client } from "@/api";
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
import { Input } from "@/components/ui/input";
import { useCan } from "@/lib/can";

/**
 * "Needed for …" (ADR 0028): marks an asset as needed outside the game, changes the purpose or removes the mark.
 * Suggestions are the purposes already used in the project (first page of the cast in state `needed`, loaded only on
 * open). Editor and up only. With `open` and `onOpenChange` the caller controls the dialog (e.g. from a menu), and
 * there is no button of its own.
 */
export function NeededButton({
  project,
  assetId,
  name,
  purpose,
  size,
  open: controlled,
  onOpenChange,
}: {
  project: string;
  assetId: string;
  name: string;
  purpose: string | null;
  size?: "sm";
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const mayWrite = useCan(project, "write");
  const [own, setOwn] = useState(false);
  const open = controlled ?? own;
  const setOpen = onOpenChange ?? setOwn;
  const [value, setValue] = useState(purpose ?? "");
  const listId = useId();
  const inputId = useId();
  const queryClient = useQueryClient();
  // ponytail: suggestions only from the first page (50 entries); enough for a project's handful of purposes, otherwise a dedicated route.
  const known = useInfiniteQuery({ ...castQuery(project, { state: "needed" }), enabled: open });
  const purposes = [
    ...new Set(
      known.data?.pages[0]?.items.flatMap((e) => (e.neededFor ? [e.neededFor] : [])) ?? [],
    ),
  ].sort();
  const params = { params: { path: { id: assetId } } };
  const save = useMutation({
    mutationFn: async (next: string | null) =>
      unwrap(
        next === null
          ? await client.api.DELETE("/assets/{id}/needed", params)
          : await client.api.PUT("/assets/{id}/needed", { ...params, body: { purpose: next } }),
      ),
    onSuccess: () => {
      setOpen(false);
      void queryClient.invalidateQueries({ queryKey: ASSETS_KEY });
    },
  });
  // When the caller opens the dialog it starts with the current purpose, as after a click on the own button.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only opening refills the field
  useEffect(() => {
    if (controlled) setValue(purpose ?? "");
  }, [controlled]);

  if (!mayWrite) return null;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setValue(purpose ?? "");
        else save.reset();
      }}
    >
      {controlled === undefined && (
        <DialogTrigger asChild>
          <Button variant="outline" size={size} aria-label={t("needed.openFor", { name })}>
            <BookmarkIcon />
            {t(purpose ? "needed.change" : "needed.open")}
          </Button>
        </DialogTrigger>
      )}
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (value.trim()) save.mutate(value.trim());
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("needed.title", { name })}</DialogTitle>
            <DialogDescription>{t("needed.description")}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5 text-sm">
            <label htmlFor={inputId} className="font-medium">
              {t("needed.purpose")}
            </label>
            <Input
              id={inputId}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              list={listId}
              maxLength={40}
              placeholder={t("needed.placeholder")}
              autoFocus
            />
            <datalist id={listId}>
              {purposes.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
          </div>
          <FormError error={save.error} scope="needed" />
          <DialogFooter>
            {purpose && (
              <Button
                type="button"
                variant="ghost"
                className="sm:mr-auto"
                disabled={save.isPending}
                onClick={() => save.mutate(null)}
              >
                {t("needed.clear")}
              </Button>
            )}
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {t("common.cancel")}
              </Button>
            </DialogClose>
            <Button type="submit" disabled={save.isPending || !value.trim()}>
              {t("needed.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

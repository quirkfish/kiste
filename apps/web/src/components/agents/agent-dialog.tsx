import { type Agent, unwrap } from "@kiste/api";
import { HANDLE_MAX_LENGTH, HANDLE_PATTERN, NAME_MAX_LENGTH } from "@kiste/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { AGENTS_KEY, client } from "@/api";
import { Field, FormError } from "@/components/form";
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
import { suggestHandle } from "@/lib/agents";

/**
 * Dialog zum Anlegen (ohne `agent`) oder Umbenennen eines Agenten; `children` ist der Auslöser. Beim Umbenennen ändert
 * sich nur der Name, der Handle bleibt (ADR 0008). Beim Schließen verschwindet das Formular samt Eingaben und Fehlern.
 */
export function AgentDialog({ agent, children }: { agent?: Agent; children: ReactNode }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{agent ? t("agents.renameTitle") : t("agents.new")}</DialogTitle>
          <DialogDescription>
            {agent
              ? t("agents.renameDescription", { handle: agent.handle })
              : t("agents.newDescription")}
          </DialogDescription>
        </DialogHeader>
        <AgentForm agent={agent} onSaved={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

function AgentForm({ agent, onSaved }: { agent?: Agent; onSaved: () => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [name, setName] = useState(agent?.name ?? "");
  // Der Handle folgt dem Namen, bis er von Hand geändert wird; nach dem Anlegen ist er fest.
  const [handleEdit, setHandleEdit] = useState<string>();
  const handle = handleEdit ?? suggestHandle(name);

  const save = useMutation({
    // Offline nicht pausieren: Sonst liefe die Aktion erst nach der Verbindung, auch wenn der Dialog inzwischen
    // abgebrochen wurde. So scheitert sie sofort und der Dialog zeigt den Fehler.
    networkMode: "always",
    mutationFn: async () =>
      agent
        ? unwrap(
            await client.api.PATCH("/agents/{id}", {
              params: { path: { id: agent.id } },
              body: { name: name.trim() },
            }),
          )
        : unwrap(await client.api.POST("/agents", { body: { handle, name: name.trim() } })),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: AGENTS_KEY });
      onSaved();
    },
  });

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <Field
        label={t("agents.name")}
        hint={t("agents.nameHint")}
        value={name}
        onChange={(event) => setName(event.target.value)}
        maxLength={NAME_MAX_LENGTH}
        required
      />
      {!agent && (
        <Field
          label={t("agents.handle")}
          hint={t("agents.handleHint")}
          title={t("agents.handleHint")}
          value={handle}
          onChange={(event) => setHandleEdit(event.target.value)}
          pattern={HANDLE_PATTERN.source}
          maxLength={HANDLE_MAX_LENGTH}
          autoCapitalize="none"
          spellCheck={false}
          required
        />
      )}
      <FormError error={save.error} scope="agents" />
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            {t("common.cancel")}
          </Button>
        </DialogClose>
        <Button type="submit" disabled={save.isPending}>
          {t("common.save")}
        </Button>
      </DialogFooter>
    </form>
  );
}

import { type Member, type Project, type ProjectRole, unwrap } from "@kiste/api";
import { PROJECT_ROLES } from "@kiste/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { client, MEMBERS_KEY, memberCandidatesQuery } from "@/api";
import { FormError, SelectField } from "@/components/form";
import { ErrorState, LoadingState } from "@/components/states";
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
import { hardError } from "@/lib/errors";
import { memberCandidates } from "@/lib/members";

/**
 * Dialog „Mitglied hinzufügen“; `children` ist der Auslöser. Zur Wahl stehen Menschen, die die angemeldete Person sieht und
 * die noch nicht Mitglied sind (`memberCandidates`), als native Auswahl; die Rolle steht anfangs auf Betrachter, dem
 * kleinsten Recht. Beim Schließen verschwindet das Formular samt Eingaben und Fehlern.
 */
export function AddMemberDialog({
  project,
  members,
  isAdmin,
  children,
}: {
  project: Project;
  members: readonly Member[];
  isAdmin: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("members.add")}</DialogTitle>
          <DialogDescription>{t("members.addDescription")}</DialogDescription>
        </DialogHeader>
        <AddMemberForm
          project={project}
          members={members}
          isAdmin={isAdmin}
          onSaved={() => setOpen(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function AddMemberForm({
  project,
  members,
  isAdmin,
  onSaved,
}: {
  project: Project;
  members: readonly Member[];
  isAdmin: boolean;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const users = useQuery(memberCandidatesQuery);
  const [userId, setUserId] = useState("");
  const [role, setRole] = useState<ProjectRole>("viewer");

  const add = useMutation({
    mutationFn: async () =>
      unwrap(
        await client.api.POST("/projects/{project}/members", {
          params: { path: { project: project.id } },
          body: { userId, role },
        }),
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: MEMBERS_KEY });
      onSaved();
    },
  });

  if (users.isPending) return <LoadingState rows={2} rowClassName="h-10" />;
  if (hardError(users)) {
    return <ErrorState error={users.error} onRetry={() => users.refetch()} />;
  }
  const candidates = memberCandidates(users.data, members);
  // Projekt-Admins sehen nur Menschen aus ihren anderen Projekten (#184); globale Admins jeden aktiven.
  const visibility = isAdmin ? undefined : t("members.candidatesHint");

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        add.mutate();
      }}
    >
      {candidates.length === 0 ? (
        <div className="grid gap-1 text-sm">
          <p>{t("members.noCandidates")}</p>
          {visibility && <p className="text-muted-foreground">{visibility}</p>}
        </div>
      ) : (
        <>
          <SelectField
            label={t("members.person")}
            hint={visibility}
            value={userId}
            onChange={(event) => setUserId(event.target.value)}
            required
          >
            <option value="" disabled>
              {t("members.choosePerson")}
            </option>
            {candidates.map((user) => (
              <option key={user.id} value={user.id}>
                {`${user.name} (@${user.handle})`}
              </option>
            ))}
          </SelectField>
          <SelectField
            label={t("members.role")}
            hint={t(`roles.description.${role}`)}
            value={role}
            onChange={(event) => setRole(event.target.value as ProjectRole)}
          >
            {PROJECT_ROLES.map((r) => (
              <option key={r} value={r}>
                {t(`roles.${r}`)}
              </option>
            ))}
          </SelectField>
        </>
      )}
      <FormError error={add.error} scope="members" />
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            {t("common.cancel")}
          </Button>
        </DialogClose>
        <Button type="submit" disabled={add.isPending || candidates.length === 0}>
          {t("members.add")}
        </Button>
      </DialogFooter>
    </form>
  );
}

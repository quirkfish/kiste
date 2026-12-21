import {
  INVITATION_DAYS,
  INVITATION_DEFAULT_DAYS,
  INVITATION_NOTE_MAX_LENGTH,
  NAME_MAX_LENGTH,
  PROJECT_ROLES,
} from "@kiste/core";
import { type Project, type ProjectRole, unwrap } from "@quirkfish/kiste-api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { XIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { client, INVITATIONS_KEY, projectsQuery } from "@/api";
import { Field, FormError, SelectField, TextAreaField } from "@/components/form";
import { ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import {
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { hardError } from "@/lib/errors";
import {
  type InvitationDays,
  invitableProjects,
  invitationBody,
  type MembershipRow,
  nextRow,
  projectChoices,
} from "@/lib/invitations";
import { NEVER_PAUSE } from "@/lib/mutation-mode";
import { type CreatedLink, LinkCreated } from "./invite-created";
import { SecretDialog, type SecretGuard } from "./secret-dialog";

/**
 * "Invite person" dialog (F-71, ADR 0017), global admins only; `children` is the trigger. First the form, after issuing
 * the one-time display of the link (`LinkCreated`). Only the dialog's content holds the link; closing discards it.
 */
export function InviteDialog({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <SecretDialog open={open} onOpenChange={setOpen} trigger={children}>
      {(guard) => <InviteDialogBody guard={guard} />}
    </SecretDialog>
  );
}

function InviteDialogBody({ guard }: { guard: SecretGuard }) {
  const { t } = useTranslation();
  const [created, setCreated] = useState<CreatedLink>();

  if (created) {
    return (
      <LinkCreated
        title={t("invitations.created.title")}
        description={t("invitations.created.description")}
        link={created}
        onDone={guard.close}
      />
    );
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("invitations.dialog.title")}</DialogTitle>
        <DialogDescription>{t("invitations.dialog.description")}</DialogDescription>
      </DialogHeader>
      <InviteForm
        onPendingChange={guard.onPendingChange}
        onCreated={(link) => {
          setCreated(link);
          guard.onShown();
        }}
      />
    </>
  );
}

/**
 * Invitation form: suggested name and note (both optional), validity (1, 7 or 30 days) and memberships as rows of
 * project and role. A project appears in at most one row; archived ones are not offered. Deliberately no switch for
 * admin rights. On success link and expiry go to `onCreated`; the mutation response that React Query stores carries
 * neither token nor link.
 */
function InviteForm({
  onCreated,
  onPendingChange,
}: {
  onCreated: (link: CreatedLink) => void;
  onPendingChange: (pending: boolean) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const projects = useQuery(projectsQuery);
  const [suggestedName, setSuggestedName] = useState("");
  const [note, setNote] = useState("");
  const [days, setDays] = useState<InvitationDays>(INVITATION_DEFAULT_DAYS);
  // Every row has a fixed key: if its project changes it stays the same row (and keeps focus).
  const [rows, setRows] = useState<(MembershipRow & { key: number })[]>([]);
  const lastKey = useRef(0);

  const create = useMutation({
    ...NEVER_PAUSE,
    mutationFn: async () => {
      onPendingChange(true);
      try {
        const created = unwrap(
          await client.api.POST("/invitations", {
            body: invitationBody({ suggestedName, note, expiresInDays: days, memberships: rows }),
          }),
        );
        // Token and link (which carries the token in the fragment) go to the dialog only.
        const { token: _token, url, ...invitation } = created;
        onCreated({ url, expiresAt: invitation.expiresAt });
        return invitation;
      } finally {
        onPendingChange(false);
      }
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: INVITATIONS_KEY }),
  });

  const choices = invitableProjects(projects.data ?? []);
  const next = nextRow(choices, rows);
  const setRow = (index: number, row: MembershipRow) =>
    setRows(rows.map((current, i) => (i === index ? { ...current, ...row } : current)));

  return (
    <form
      className="grid min-w-0 gap-4"
      aria-busy={create.isPending}
      onSubmit={(event) => {
        event.preventDefault();
        create.mutate();
      }}
    >
      <Field
        label={t("invitations.form.suggestedName")}
        hint={t("invitations.form.suggestedNameHint")}
        value={suggestedName}
        onChange={(event) => setSuggestedName(event.target.value)}
        maxLength={NAME_MAX_LENGTH}
      />
      <TextAreaField
        label={t("invitations.form.note")}
        hint={t("invitations.form.noteHint", { max: INVITATION_NOTE_MAX_LENGTH })}
        value={note}
        onChange={(event) => setNote(event.target.value)}
        maxLength={INVITATION_NOTE_MAX_LENGTH}
        rows={2}
      />
      <SelectField
        label={t("invitations.form.expires")}
        value={days}
        onChange={(event) => setDays(Number(event.target.value) as InvitationDays)}
      >
        {INVITATION_DAYS.map((choice) => (
          <option key={choice} value={choice}>
            {t("invitations.form.days", { count: choice })}
          </option>
        ))}
      </SelectField>
      <fieldset className="grid min-w-0 gap-2">
        <legend className="mb-1 font-medium text-sm">{t("invitations.form.projects")}</legend>
        {projects.isPending ? (
          <LoadingState rows={1} rowClassName="h-10" />
        ) : hardError(projects) ? (
          <ErrorState error={projects.error} onRetry={() => projects.refetch()} />
        ) : (
          <>
            {rows.length === 0 && (
              <p className="text-muted-foreground text-sm">{t("invitations.form.noProjects")}</p>
            )}
            {rows.length > 0 && (
              <ul className="grid gap-2" aria-label={t("invitations.form.projects")}>
                {rows.map((row, index) => (
                  <MembershipLine
                    key={row.key}
                    row={row}
                    choices={projectChoices(choices, rows, index)}
                    onChange={(changed) => setRow(index, changed)}
                    onRemove={() => setRows(rows.filter((_, i) => i !== index))}
                  />
                ))}
              </ul>
            )}
            {next ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="justify-self-start"
                onClick={() => {
                  lastKey.current += 1;
                  setRows([...rows, { ...next, key: lastKey.current }]);
                }}
              >
                {t("invitations.form.addProject")}
              </Button>
            ) : (
              <p className="text-muted-foreground text-xs">
                {t(
                  choices.length === 0
                    ? "invitations.form.noActiveProjects"
                    : "invitations.form.allProjects",
                )}
              </p>
            )}
          </>
        )}
      </fieldset>
      <FormError error={create.error} scope="invitations" />
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline" disabled={create.isPending}>
            {t("common.cancel")}
          </Button>
        </DialogClose>
        <Button type="submit" disabled={create.isPending || !projects.isSuccess}>
          {t(create.isPending ? "invitations.form.submitting" : "invitations.form.submit")}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** A "project and role" row with remove; stacked on phones, side by side otherwise. */
function MembershipLine({
  row,
  choices,
  onChange,
  onRemove,
}: {
  row: MembershipRow;
  choices: readonly Project[];
  onChange: (row: MembershipRow) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const name = choices.find((project) => project.id === row.project)?.name ?? row.project;
  return (
    <li className="grid min-w-0 gap-2 rounded-lg border p-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,11rem)_auto] sm:items-end">
      <SelectField
        label={t("invitations.form.project")}
        value={row.project}
        onChange={(event) => onChange({ ...row, project: event.target.value })}
      >
        {choices.map((project) => (
          <option key={project.id} value={project.id}>
            {project.name}
          </option>
        ))}
      </SelectField>
      <SelectField
        label={t("invitations.form.role")}
        aria-label={t("invitations.form.roleIn", { project: name })}
        value={row.role}
        onChange={(event) => onChange({ ...row, role: event.target.value as ProjectRole })}
      >
        {PROJECT_ROLES.map((role) => (
          <option key={role} value={role}>
            {t(`roles.${role}`)}
          </option>
        ))}
      </SelectField>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={t("invitations.form.remove", { project: name })}
        onClick={onRemove}
      >
        <XIcon />
        <span className="sm:sr-only">{t("invitations.form.removeShort")}</span>
      </Button>
    </li>
  );
}

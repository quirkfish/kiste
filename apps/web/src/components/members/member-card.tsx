import { type Member, type Project, type ProjectRole, unwrap } from "@kiste/api";
import { PROJECT_ROLES } from "@kiste/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { client, MEMBERS_KEY, PROJECTS_KEY } from "@/api";
import { Actor } from "@/components/actor";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormError, SelectField } from "@/components/form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { isLastAdmin, leavesPage } from "@/lib/members";

/**
 * Ein Mitglied mit seiner Rolle (native Auswahl, speichert sofort beim Wählen) und „Entfernen“ (nach Rückfrage). Der
 * letzte aktive Projekt-Admin lässt sich weder herabstufen noch entfernen; die Karte sperrt beides und sagt warum. Eine
 * eigene Änderung, nach der die Seite für die Person verschwindet (`leavesPage`), fragt zuerst und führt danach weg.
 * Standard-`networkMode`: keine Antwort ist ein Geheimnis, keine Änderung eine Entscheidung im Kreislauf (#173).
 */
export function MemberCard({
  project,
  member,
  members,
  me,
}: {
  project: Project;
  member: Member;
  /** Alle Mitglieder, für die Regel „letzter Projekt-Admin“. */
  members: readonly Member[];
  me: { id: string; isAdmin: boolean };
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const roleSelect = useRef<HTMLSelectElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  // Was die Rückfrage gerade fragt: eine eigene Herabstufung (die neue Rolle) oder das Entfernen; `null` ohne Rückfrage.
  const [asking, setAsking] = useState<{ role: ProjectRole } | "remove" | null>(null);
  // Bleibt nach dem Schließen stehen, damit der Dialog in seiner Ausblendzeit nicht den Text wechselt.
  const [question, setQuestion] = useState<{ role: ProjectRole } | "remove">("remove");
  const name = member.user.name;
  const own = member.user.id === me.id;
  const locked = isLastAdmin(members, member.user.id);

  /** Nach einer eigenen Änderung, die die Seite nimmt: erst weg, dann die Projektliste mit der neuen Rolle laden. */
  async function leave(to: "/p/$project" | "/projekte") {
    await navigate(to === "/projekte" ? { to } : { to, params: { project: project.slug } });
    await queryClient.invalidateQueries({ queryKey: PROJECTS_KEY });
  }

  const change = useMutation({
    mutationFn: async (role: ProjectRole) =>
      unwrap(
        await client.api.PATCH("/projects/{project}/members/{userId}", {
          params: { path: { project: project.id, userId: member.user.id } },
          body: { role },
        }),
      ),
    onSuccess: async (_, role) => {
      if (leavesPage(me, member, role)) return leave("/p/$project");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: MEMBERS_KEY }),
        // Die eigene Rolle steht auch in der Projektliste (`useCan`).
        own && queryClient.invalidateQueries({ queryKey: PROJECTS_KEY }),
      ]);
      setAsking(null);
    },
  });

  const remove = useMutation({
    mutationFn: async () =>
      unwrap(
        await client.api.DELETE("/projects/{project}/members/{userId}", {
          params: { path: { project: project.id, userId: member.user.id } },
        }),
      ),
    onSuccess: async () => {
      if (leavesPage(me, member, null)) return leave("/projekte");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: MEMBERS_KEY }),
        own && queryClient.invalidateQueries({ queryKey: PROJECTS_KEY }),
      ]);
      setAsking(null);
    },
  });

  function ask(next: { role: ProjectRole } | "remove") {
    change.reset();
    remove.reset();
    setQuestion(next);
    setAsking(next);
  }

  const pending = change.isPending || remove.isPending;
  // Während des Speicherns die gewählte Rolle, sonst (auch nach einem Fehler) die des Servers.
  const shown = change.isPending ? change.variables : member.role;
  const demoting = typeof question === "object" ? question.role : undefined;

  return (
    <li className="grid min-w-0 gap-3 rounded-xl border bg-card p-4 text-card-foreground">
      <div className="flex min-w-0 items-start gap-3">
        <Actor user={member.user} size="md" className="mt-0.5" />
        <div className="min-w-0 flex-1">
          <h3 className="break-words font-medium">{name}</h3>
          <p className="break-all font-mono text-muted-foreground text-xs">@{member.user.handle}</p>
        </div>
        {own && <Badge>{t("members.you")}</Badge>}
        {member.disabledAt && <Badge>{t("members.disabled")}</Badge>}
        <Button
          ref={removeButton}
          variant="ghost"
          size="sm"
          aria-label={t("members.removeLabel", { name })}
          disabled={locked || pending}
          onClick={() => ask("remove")}
        >
          {t("members.remove")}
        </Button>
      </div>
      <SelectField
        ref={roleSelect}
        label={t("members.role")}
        aria-label={t("members.roleOf", { name })}
        hint={locked ? t("members.lastAdmin") : t(`roles.description.${shown}`)}
        value={shown}
        disabled={locked || pending}
        onChange={(event) => {
          const role = event.target.value as ProjectRole;
          if (role === member.role) return;
          if (leavesPage(me, member, role)) ask({ role });
          else {
            remove.reset();
            change.mutate(role);
          }
        }}
      >
        {PROJECT_ROLES.map((role) => (
          <option key={role} value={role}>
            {t(`roles.${role}`)}
          </option>
        ))}
      </SelectField>
      {change.isPending && !asking && (
        <p role="status" className="text-muted-foreground text-sm">
          {t("members.saving")}
        </p>
      )}
      {!asking && <FormError error={change.error ?? remove.error} scope="members" />}
      <ConfirmDialog
        open={asking !== null}
        onOpenChange={(open) => {
          if (!open) setAsking(null);
        }}
        title={
          demoting
            ? t("members.leaveDemote.title")
            : own && !me.isAdmin
              ? t("members.leaveRemove.title")
              : t("members.removeDialog.title", { name })
        }
        description={
          demoting
            ? t("members.leaveDemote.description", { role: t(`roles.${demoting}`) })
            : own && !me.isAdmin
              ? t("members.leaveRemove.description")
              : t("members.removeDialog.description", { name })
        }
        confirmLabel={
          demoting
            ? t("members.leaveDemote.confirm")
            : own && !me.isAdmin
              ? t("members.leaveRemove.confirm")
              : t("members.removeDialog.confirm")
        }
        pending={pending}
        error={demoting ? change.error : remove.error}
        errorScope="members"
        onConfirm={() => (demoting ? change.mutate(demoting) : remove.mutate())}
        onCloseAutoFocus={(event) => {
          // Zurück zum Auslöser (der Dialog hat keinen, den Radix kennt); nach dem Weggehen gibt es ihn nicht mehr.
          event.preventDefault();
          (demoting ? roleSelect : removeButton).current?.focus();
        }}
      />
    </li>
  );
}

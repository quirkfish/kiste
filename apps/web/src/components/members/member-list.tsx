import type { Member, Project } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { membersQuery, meQuery } from "@/api";
import { AddMemberDialog } from "@/components/members/add-member-dialog";
import { MemberCard } from "@/components/members/member-card";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { hardError } from "@/lib/errors";
import { sortMembers } from "@/lib/members";

/**
 * Abschnitt „Mitglieder“ der Projekteinstellungen: Hinweise, wer nicht in der Liste steht (globale Admins ohne eigene
 * Mitgliedschaft, Agenten), „Mitglied hinzufügen“ (in Projektfarbe wie „Speichern“ darüber) und die Liste. Nur für
 * Projekt-Admins und globale Admins gerendert;
 * die Mitglieder-API antwortet allen anderen mit 403.
 */
export function MemberSection({ project, isAdmin }: { project: Project; isAdmin: boolean }) {
  const { t } = useTranslation();
  const members = useQuery(membersQuery(project.id));

  return (
    <section aria-labelledby="members-title" data-crate={project.color}>
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 id="members-title" className="font-semibold text-xl">
          {t("members.title")}
        </h2>
        {members.data && (
          <AddMemberDialog project={project} members={members.data} isAdmin={isAdmin}>
            <Button variant="crate" className="ml-auto">
              <PlusIcon />
              {t("members.add")}
            </Button>
          </AddMemberDialog>
        )}
      </div>
      <div className="mb-4 grid gap-1 text-muted-foreground text-sm">
        <p>{t("members.intro")}</p>
        <p>{t("members.adminsHint")}</p>
        <p>
          {t("members.agentsHint")}
          {isAdmin && (
            <>
              {" "}
              {/* Am Handy 44 px hoch (Tippfläche). */}
              <Link
                to="/admin/agents"
                className="items-center underline underline-offset-2 hover:text-foreground max-lg:inline-flex max-lg:min-h-11"
              >
                {t("members.agentsLink")}
              </Link>
            </>
          )}
        </p>
      </div>
      {members.isPending ? (
        <LoadingState />
      ) : hardError(members) ? (
        <ErrorState error={members.error} onRetry={() => members.refetch()} />
      ) : (
        <MemberList project={project} members={members.data} />
      )}
    </section>
  );
}

/** Die Mitglieder als Karten, nach Rolle absteigend, dann nach Name. */
function MemberList({ project, members }: { project: Project; members: Member[] }) {
  const { t } = useTranslation();
  const me = useQuery(meQuery);
  if (members.length === 0) return <EmptyState title={t("members.empty")} />;
  const who = { id: me.data?.id ?? "", isAdmin: me.data?.isAdmin ?? false };
  return (
    <ul className="grid gap-3" aria-label={t("members.list")}>
      {sortMembers(members).map((member) => (
        <MemberCard
          key={member.user.id}
          project={project}
          member={member}
          members={members}
          me={who}
        />
      ))}
    </ul>
  );
}

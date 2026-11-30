import type { Project } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { meQuery } from "@/api";
import { ConsumerSection } from "@/components/consumers/consumer-section";
import { MemberSection } from "@/components/members/member-list";
import { ProjectHeading, ProjectLoader, ProjectTabs } from "@/components/project-frame";
import { ProjectSettingsSection } from "@/components/project-settings-section";
import { LoadingState, NotFound } from "@/components/states";
import { useCan, useRole } from "@/lib/can";

/**
 * Einstellungen eines Projekts (F-72, ADR 0016, ADR 0026, ADR 0029): das Projekt selbst (Name, Beschreibung, Farbe,
 * Archivieren; die Adresse nur zur Information), die Mitglieder und „Abmelden“ nur für Projekt-Admins und globale
 * Admins, die Verbraucher für jeden im Projekt. Wer das Projekt nicht sieht, bekommt die 404-Seite. Das sichert nichts
 * ab, das tut der Server (403 `insufficient_role`), es erspart nur Anfragen und tote Knöpfe.
 */
export const Route = createFileRoute("/_app/p/$project/settings")({ component: SettingsPage });

function SettingsPage() {
  const { project: slug } = Route.useParams();
  return (
    <ProjectLoader slug={slug}>
      {(project) => <Settings key={project.id} project={project} />}
    </ProjectLoader>
  );
}

function Settings({ project }: { project: Project }) {
  const me = useQuery(meQuery);
  const { loading } = useRole(project.slug);
  const read = useCan(project.slug, "read");
  const manage = useCan(project.slug, "manage");
  const isAdmin = me.data?.isAdmin ?? false;
  // Solange die Projektliste lädt, ist die Rolle offen: weder die Seite noch ein falsches „nicht gefunden“.
  if (!read) return loading ? <LoadingState rows={1} className="max-w-md" /> : <NotFound />;
  return (
    <>
      <ProjectHeading project={project} />
      <ProjectTabs slug={project.slug} />
      <div className="mt-6 grid max-w-3xl gap-10">
        {manage && <ProjectSettingsSection key={project.id} project={project} />}
        {manage && <MemberSection project={project} isAdmin={isAdmin} />}
        <ConsumerSection project={project.slug} mayManage={manage} />
      </div>
    </>
  );
}

import type { Project } from "@quirkfish/kiste-api";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { meQuery } from "@/api";
import { ConsumerSection } from "@/components/consumers/consumer-section";
import { MemberSection } from "@/components/members/member-list";
import { ProjectHeading, ProjectLoader, ProjectTabs } from "@/components/project-frame";
import { ProjectSettingsSection } from "@/components/project-settings-section";
import { LoadingState, NotFound } from "@/components/states";
import { ProjectStorageSection } from "@/components/storage/storage-usage";
import { useCan, useRole } from "@/lib/can";

/**
 * A project's settings (F-72, ADR 0016, ADR 0026, ADR 0029): the project itself (name, description, colour, archive; the
 * URL for information only), the members, its storage (ADR 0036) and signing off consumers only for project admins and global admins, the consumers for
 * everyone in the project. Whoever cannot see the project gets the 404 page. This secures nothing, the server does that
 * (403 `insufficient_role`); it only saves requests and dead buttons.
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
  // While the project list loads, the role is open: neither the page nor a wrong "not found".
  if (!read) return loading ? <LoadingState rows={1} className="max-w-md" /> : <NotFound />;
  return (
    <>
      <ProjectHeading project={project} />
      <ProjectTabs slug={project.slug} />
      <div className="mt-6 grid max-w-3xl gap-10">
        {manage && <ProjectSettingsSection key={project.id} project={project} />}
        {manage && <MemberSection project={project} isAdmin={isAdmin} />}
        {manage && <ProjectStorageSection project={project.id} />}
        <ConsumerSection project={project.slug} mayManage={manage} />
      </div>
    </>
  );
}

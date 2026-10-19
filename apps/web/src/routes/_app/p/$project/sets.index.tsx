import { createFileRoute } from "@tanstack/react-router";
import { ProjectHeading, ProjectLoader, ProjectTabs } from "@/components/project-frame";
import { SetList } from "@/components/sets/set-list";

/** Zweite Ansicht eines Projekts: seine Kandidaten-Sets. */
export const Route = createFileRoute("/_app/p/$project/sets/")({ component: SetsPage });

function SetsPage() {
  const { project: slug } = Route.useParams();
  return (
    <ProjectLoader slug={slug}>
      {(project) => (
        <>
          <ProjectHeading project={project} />
          <ProjectTabs slug={project.slug} />
          <div className="mt-6">
            <SetList project={project.slug} />
          </div>
        </>
      )}
    </ProjectLoader>
  );
}

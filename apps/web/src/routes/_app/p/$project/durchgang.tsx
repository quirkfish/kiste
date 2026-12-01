import { createFileRoute } from "@tanstack/react-router";
import { PassPage } from "@/components/pass/pass-page";
import { ProjectLoader } from "@/components/project-frame";
import { parsePassSearch } from "@/lib/pass";

/**
 * The pass (ADR 0025, section 4): the project's new assets one after another, with verdicts by keyboard. `?type=` filters
 * like the list, `?at=` is the position (reloading returns there).
 */
export const Route = createFileRoute("/_app/p/$project/durchgang")({
  validateSearch: parsePassSearch,
  component: PassRoute,
});

function PassRoute() {
  const { project: slug } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <ProjectLoader slug={slug}>
      {(project) => (
        <PassPage
          project={project}
          search={search}
          onAt={(at) => void navigate({ search: { ...search, at }, replace: true })}
        />
      )}
    </ProjectLoader>
  );
}

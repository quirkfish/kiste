import { createFileRoute } from "@tanstack/react-router";
import { PassPage } from "@/components/pass/pass-page";
import { ProjectLoader } from "@/components/project-frame";
import { parsePassSearch } from "@/lib/pass";

/**
 * Der Durchgang (ADR 0025, Abschnitt 4): die neuen Assets des Projekts nacheinander, mit Urteilen per Tastatur. `?type=`
 * filtert wie die Liste, `?at=` ist die Stelle (Neuladen kehrt dorthin zurück).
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

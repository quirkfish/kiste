import type { Project } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { lazy, type ReactNode, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { projectQuery } from "@/api";
import { RoleNotice } from "@/components/role-notice";
import { ErrorState, LoadingState, NotFound } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { useCan } from "@/lib/can";
import { hardError, isNotFound } from "@/lib/errors";
import { markdownToPlainText } from "@/lib/markdown-text";

// react-markdown mit remark-gfm steckt im Chunk des Markdown-Viewers: Bis er da ist, steht die Beschreibung schlicht da.
const MarkdownView = lazy(() => import("@/components/asset-detail/markdown-view"));

/**
 * Lädt das Projekt unter diesem Slug und zeigt währenddessen den Ladezustand, bei einem unbekannten die 404-Seite, sonst
 * den Fehler; mit dem Projekt ruft es `children` auf. Gemeinsam für die Ansichten eines Projekts (Assets, Kandidaten-Sets).
 */
export function ProjectLoader({
  slug,
  children,
}: {
  slug: string;
  children: (project: Project) => ReactNode;
}) {
  const project = useQuery(projectQuery(slug));
  if (project.isPending) return <LoadingState rows={1} className="max-w-md" />;
  if (hardError(project)) {
    return isNotFound(project.error) ? (
      <NotFound />
    ) : (
      <ErrorState error={project.error} onRetry={() => project.refetch()} />
    );
  }
  return children(project.data);
}

/**
 * Kopf einer Projektansicht: Name, Hinweis „archiviert“, Aktionen (`children`, rechts), die Beschreibung als gerendertes
 * Markdown (ADR 0029; schlicht wie ein Kommentar, ohne rohes HTML) und für Betrachter und Kommentatoren der Rollenhinweis.
 */
export function ProjectHeading({ project, children }: { project: Project; children?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="font-semibold text-2xl">{project.name}</h1>
        {project.archivedAt && <Badge>{t("projects.archived")}</Badge>}
        {children}
      </div>
      {project.description && (
        <div className="mt-2 max-w-prose text-muted-foreground" data-slot="project-description">
          <Suspense
            fallback={<p className="text-sm">{markdownToPlainText(project.description)}</p>}
          >
            <MarkdownView compact mentions={NO_MENTIONS} text={project.description} />
          </Suspense>
        </div>
      )}
      <RoleNotice project={project.slug} className="mt-2" />
    </>
  );
}

/** Eine Beschreibung hebt keine `@handle` hervor: Sie erwähnt niemanden, der Server merkt sich dort keine Erwähnungen. */
const NO_MENTIONS: readonly string[] = [];

/** Ein Reiter (Projektansichten, Verwaltung); am Handy 44 px hoch (Tippfläche). */
export const TAB =
  "-mb-px inline-flex items-center border-b-2 border-transparent px-3 py-2 text-muted-foreground text-sm hover:text-foreground max-lg:min-h-11";
export const ACTIVE_TAB = { className: "border-primary font-medium text-foreground" };

/**
 * Umschalter zwischen den Ansichten eines Projekts: „Assets“ und, für jeden, der das Projekt sieht, „Einstellungen“
 * (dort die Verbraucher, ADR 0026; Mitglieder nur für Projekt-Admins); je eine Route mit Link-Reiter. Der aktive trägt `aria-current="page"`. Die Suchparameter der Adresse
 * (Filter der Asset-Ansicht) zählen für „aktiv“ nicht: `exact` verlangt sonst, dass sie dem des Links entsprechen, und auf
 * `?q=hull` wäre kein Reiter aktiv.
 */
export function ProjectTabs({ slug }: { slug: string }) {
  const { t } = useTranslation();
  const read = useCan(slug, "read");
  return (
    <nav aria-label={t("project.views")} className="mt-4 flex gap-1 border-b">
      <Link
        to="/p/$project"
        params={{ project: slug }}
        activeOptions={{ exact: true, includeSearch: false }}
        activeProps={ACTIVE_TAB}
        className={TAB}
      >
        {t("project.tabs.assets")}
      </Link>
      {read && (
        <Link
          to="/p/$project/settings"
          params={{ project: slug }}
          activeOptions={{ includeSearch: false }}
          activeProps={ACTIVE_TAB}
          className={TAB}
        >
          {t("project.tabs.settings")}
        </Link>
      )}
    </nav>
  );
}

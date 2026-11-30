import type { Project } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { lazy, type ReactNode, Suspense, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { projectQuery } from "@/api";
import { Crate } from "@/components/crate";
import { RoleNotice } from "@/components/role-notice";
import { ErrorState, LoadingState, NotFound } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { useCan } from "@/lib/can";
import { hardError, isNotFound } from "@/lib/errors";
import { markdownToPlainText } from "@/lib/markdown-text";
import { cn } from "@/lib/utils";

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
 * Kopf einer Projektansicht (ADR 0029, Abschnitt 6): die Kiste in Projektfarbe, der Name in der Titelschrift mit „archiviert“,
 * die Beschreibung als gerendertes Markdown (schlicht wie ein Kommentar, ohne rohes HTML) auf zwei Zeilen, aufklappbar,
 * wenn sie länger ist, rechts die Aktionen (`children`) und für Betrachter und Kommentatoren der Rollenhinweis. Der Kopf
 * trägt `data-crate`, damit Tasten der Variante `crate` darin die Projektfarbe haben. Am Handy stehen die Aktionen unter
 * dem Namen und brechen um.
 */
export function ProjectHeading({ project, children }: { project: Project; children?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <header data-crate={project.color} data-slot="project-heading" className="grid gap-2">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex min-w-0 items-start gap-4">
          <Crate color={project.color} size="lg" className="mt-1" />
          <div className="min-w-0">
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              <h1 className="type-page-title min-w-0 break-words max-lg:text-[28px]">
                {project.name}
              </h1>
              {project.archivedAt && <Badge>{t("projects.archived")}</Badge>}
            </div>
            {project.description && <ProjectDescription text={project.description} />}
          </div>
        </div>
        {children && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 lg:justify-end">
            {children}
          </div>
        )}
      </div>
      <RoleNotice project={project.slug} />
    </header>
  );
}

/**
 * Die Beschreibung im Kopf: zwei Zeilen, darunter „Mehr anzeigen“, solange sie länger ist (gemessen am Inhalt, auch
 * nachdem der Markdown-Viewer geladen hat), aufgeklappt ganz mit „Weniger anzeigen“.
 */
function ProjectDescription({ text }: { text: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const outer = box.current;
    const inner = content.current;
    if (!outer || !inner) return;
    const measure = () => {
      if (!open) setLong(inner.scrollHeight > outer.clientHeight + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(inner);
    observer.observe(outer);
    return () => observer.disconnect();
  }, [open]);
  return (
    <div className="mt-1 max-w-[62ch] text-muted-foreground">
      <div
        ref={box}
        id={id}
        data-slot="project-description"
        className={cn("break-words", !open && "line-clamp-2")}
      >
        <div ref={content}>
          <Suspense fallback={<p className="text-sm">{markdownToPlainText(text)}</p>}>
            <MarkdownView compact mentions={NO_MENTIONS} text={text} />
          </Suspense>
        </div>
      </div>
      {(long || open) && (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          className="mt-0.5 rounded-sm font-medium text-foreground text-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring max-lg:min-h-11"
        >
          {open ? t("project.description.less") : t("project.description.more")}
        </button>
      )}
    </div>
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

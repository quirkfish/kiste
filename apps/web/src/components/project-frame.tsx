import type { Project } from "@quirkfish/kiste-api";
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

// react-markdown with remark-gfm lives in the Markdown viewer's chunk: until it has loaded the description is shown plain.
const MarkdownView = lazy(() => import("@/components/asset-detail/markdown-view"));

/**
 * Loads the project under this slug and shows the loading state meanwhile, the 404 page for an unknown one, otherwise
 * the error; with the project it calls `children`. Shared by a project's views (assets, candidate sets).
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
 * Header of a project view (ADR 0029, section 6): the crate in the project colour, the name in the title font with
 * "archived", the description as rendered Markdown (plain like a comment, without raw HTML) on two lines, expandable when
 * longer, on the right the actions (`children`) and for viewers and commenters the role notice. The header carries
 * `data-crate` so `crate` variant buttons inside have the project colour. On phones the actions sit below the name and
 * wrap.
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
 * The description in the header: two lines, with "Show more" below while it is longer (measured on the content, also
 * after the Markdown viewer has loaded), expanded in full with "Show less".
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

/** A description highlights no `@handle`: it mentions nobody, the server records no mentions there. */
const NO_MENTIONS: readonly string[] = [];

/** A tab (project views, administration); 44 px high on phones (touch target). */
export const TAB =
  "-mb-px inline-flex items-center border-b-2 border-transparent px-3 py-2 text-muted-foreground text-sm hover:text-foreground max-lg:min-h-11";
export const ACTIVE_TAB = { className: "border-primary font-medium text-foreground" };

/**
 * Switch between a project's views: "Assets" and, for everyone who can see the project, "Settings" (with the consumers,
 * ADR 0026; members only for project admins); one route each with a link tab. The active one has `aria-current="page"`.
 * The URL's search params (filters of the asset view) do not count for "active": otherwise `exact` requires them to
 * match the link's, and on `?q=hull` no tab would be active.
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

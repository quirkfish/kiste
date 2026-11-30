import type { Project } from "@kiste/api";
import { Link } from "@tanstack/react-router";
import { PlayIcon, PlusIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Crate } from "@/components/crate";
import { ProjectDialog } from "@/components/project-dialog";
import { InventoryLegend, InventoryStrip } from "@/components/start/inventory-strip";
import { Button } from "@/components/ui/button";
import { markdownToPlainText } from "@/lib/markdown-text";
import type { WallProject } from "@/lib/start";
import { cn } from "@/lib/utils";

/** So viel der Beschreibung liest die Kachel: Der Helfer für Klartext rechnet bei böswilliger Eingabe quadratisch. */
const DESCRIPTION_CHARS = 1000;

/** Die Beschreibung als Klartext, auf die ersten `DESCRIPTION_CHARS` Zeichen gekappt (die Kachel zeigt zwei Zeilen). */
export const tileDescription = (markdown: string | null | undefined) =>
  markdown ? markdownToPlainText(markdown.slice(0, DESCRIPTION_CHARS), 240) : "";

/**
 * Eine Kachel der Projektwand (ADR 0029, Abschnitt 2): Kiste, Name, Beschreibung als Klartext, die Zahl der neuen Assets,
 * Bestandsstreifen mit Legende und „Durchgang starten · n“ (ohne Neues „Öffnen“). Der Name ist der Link aufs Projekt und
 * deckt die ganze Kachel ab; die Taste liegt darüber.
 */
function ProjectTile({ item }: { item: WallProject }) {
  const { t } = useTranslation();
  const { project, counts, synced, fresh } = item;
  const description = tileDescription(project.description);
  const params = { project: project.slug };
  return (
    <li
      data-crate={project.color}
      data-slot="project-tile"
      className="relative flex min-w-0 flex-col gap-3 rounded-tile bg-card p-[18px] shadow-edge ring-1 ring-border transition-transform duration-120 focus-within:ring-2 focus-within:ring-ring hover:-translate-y-0.5"
    >
      <div className="flex min-w-0 items-start gap-3">
        <Crate color={project.color} size="md" className="mt-1" />
        <div className="min-w-0 flex-1">
          <h3 className="type-tile-title truncate">
            <Link
              to="/p/$project"
              params={params}
              search={{}}
              // Die ganze Kachel ist der Link; der Fokus zeigt sich als Ring um die Kachel (`focus-within`).
              className="outline-none after:absolute after:inset-0 after:rounded-tile after:content-['']"
            >
              {project.name}
            </Link>
          </h3>
          {description && (
            <p className="line-clamp-2 break-words text-muted-foreground type-meta">
              {description}
            </p>
          )}
        </div>
        {fresh > 0 && (
          <p className="grid shrink-0 justify-items-end leading-none">
            <span className="type-number">{fresh}</span>
            <span className="text-muted-foreground text-xs">{t("start.wall.new")}</span>
          </p>
        )}
      </div>
      <InventoryStrip counts={counts} synced={synced} />
      <InventoryLegend counts={counts} synced={synced} className="-mt-1" />
      <div className="relative mt-auto flex">
        {fresh > 0 ? (
          <Button asChild variant="crate">
            <Link to="/p/$project/durchgang" params={params} search={{}}>
              <PlayIcon className="fill-current" />
              {t("start.wall.startPass")}
              <span className="mono rounded-full bg-black/15 px-2 text-xs">{fresh}</span>
            </Link>
          </Button>
        ) : (
          <Button asChild variant="outline">
            <Link
              to="/p/$project"
              params={params}
              search={{}}
              aria-label={t("start.wall.openLabel", { name: project.name })}
            >
              {t("start.wall.open")}
            </Link>
          </Button>
        )}
      </div>
    </li>
  );
}

/** Die Wand: je Projekt mit Assets eine Kachel, so viele Spalten, wie mit 19 rem passen (am Handy eine). */
export function ProjectWall({ items }: { items: readonly WallProject[] }) {
  const { t } = useTranslation();
  return (
    <ul
      aria-label={t("start.wall.label")}
      className="grid grid-cols-[repeat(auto-fill,minmax(min(19rem,100%),1fr))] gap-3.5"
    >
      {items.map((item) => (
        <ProjectTile key={item.project.id} item={item} />
      ))}
    </ul>
  );
}

/**
 * Die Zeile „Leer“: Projekte ohne Assets als Chips mit Kiste, dahinter „Neues Projekt“ für globale Admins (ADR 0016).
 * Ohne leere Projekte und ohne das Recht zum Anlegen steht nichts da.
 */
export function EmptyProjects({
  projects,
  mayCreate,
}: {
  projects: readonly Project[];
  mayCreate: boolean;
}) {
  const { t } = useTranslation();
  if (projects.length === 0 && !mayCreate) return null;
  return (
    <div className="flex flex-wrap items-center gap-2" data-slot="empty-projects">
      {projects.length > 0 && (
        <>
          <span aria-hidden className="mr-0.5 text-muted-foreground text-sm">
            {t("start.empty")}
          </span>
          <ul aria-label={t("start.empty")} className="contents">
            {projects.map((project) => (
              <li key={project.id} data-crate={project.color} className="min-w-0 max-w-full">
                <Link
                  to="/p/$project"
                  params={{ project: project.slug }}
                  search={{}}
                  className="inline-flex h-8 max-w-full items-center gap-2 rounded-pill bg-card pr-3 pl-2.5 font-semibold text-[13px] text-muted-foreground shadow-[0_2px_0_var(--edge)] ring-1 ring-border outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring max-lg:min-h-11"
                >
                  <Crate color={project.color} size="xs" />
                  <span className="truncate">{project.name}</span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
      {mayCreate && (
        <ProjectDialog>
          <Button
            variant="ghost"
            size="sm"
            className={cn("rounded-pill border border-border border-dashed")}
          >
            <PlusIcon />
            {t("projects.new")}
          </Button>
        </ProjectDialog>
      )}
    </div>
  );
}

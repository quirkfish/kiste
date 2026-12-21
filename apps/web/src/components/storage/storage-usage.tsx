import { type ProjectStorage, unwrap } from "@quirkfish/kiste-api";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { client, PROJECTS_KEY } from "@/api";
import { ErrorState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { hardError } from "@/lib/errors";
import { formatBytes } from "@/lib/format";

/** Under `PROJECTS_KEY`: deleting or archiving a project refreshes it. */
export const STORAGE_KEY = [...PROJECTS_KEY, "storage"] as const;

/** One label and value in the summary. */
function Figure({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="grid gap-0.5">
      <dt className="text-muted-foreground text-sm">{label}</dt>
      <dd className="font-semibold text-lg tabular-nums">{value}</dd>
      {hint && <dd className="text-muted-foreground text-xs">{hint}</dd>}
    </div>
  );
}

/**
 * The storage page of the admin area (ADR 0036): the data directory's total at the top, then every project with what
 * its files take, sortable. A blob shared by projects counts in each of them; the page says so.
 */
export function StorageOverview() {
  const { t, i18n } = useTranslation();
  const storage = useQuery({
    queryKey: [...STORAGE_KEY, "all"],
    queryFn: async () => unwrap(await client.api.GET("/storage")),
  });
  if (storage.isPending) return <LoadingState />;
  if (hardError(storage)) {
    return <ErrorState error={storage.error} onRetry={() => storage.refetch()} />;
  }
  const { total, projects } = storage.data;
  const bytes = (n: number) => formatBytes(n, i18n.language);
  const count = (n: number) => new Intl.NumberFormat(i18n.language).format(n);
  return (
    <div className="grid gap-6">
      <section aria-labelledby="storage-total" className="grid gap-3 rounded-panel border p-4">
        <h2 id="storage-total" className="font-semibold">
          {t("storage.total.title")}
        </h2>
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          <Figure label={t("storage.total.all")} value={bytes(total.bytes)} />
          <Figure
            label={t("storage.total.files")}
            value={bytes(total.blobs.referencedBytes)}
            hint={t("storage.total.filesHint", {
              count: total.blobs.referencedFiles,
              n: count(total.blobs.referencedFiles),
            })}
          />
          <Figure
            label={t("storage.total.unreferenced")}
            value={bytes(total.blobs.unreferencedBytes)}
            hint={t("storage.total.filesHint", {
              count: total.blobs.unreferencedFiles,
              n: count(total.blobs.unreferencedFiles),
            })}
          />
          <Figure label={t("storage.total.uploads")} value={bytes(total.uploadsBytes)} />
          <Figure label={t("storage.total.database")} value={bytes(total.databaseBytes)} />
          {total.volume && (
            <Figure
              label={t("storage.total.free")}
              value={bytes(total.volume.freeBytes)}
              hint={t("storage.total.freeHint", { size: bytes(total.volume.sizeBytes) })}
            />
          )}
        </dl>
      </section>
      <ProjectTable projects={projects} />
    </div>
  );
}

type SortKey = "name" | "inUseBytes" | "inTrashBytes" | "assets";

/** All projects with their numbers; a click (or Enter) on a column heading sorts, a second one turns the order. */
function ProjectTable({ projects }: { projects: ProjectStorage[] }) {
  const { t, i18n } = useTranslation();
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({
    key: "inUseBytes",
    desc: true,
  });
  const sorted = [...projects].sort((a, b) => {
    const order =
      sort.key === "name"
        ? a.name.localeCompare(b.name, i18n.language)
        : a[sort.key] - b[sort.key] || a.name.localeCompare(b.name, i18n.language);
    return sort.desc ? -order : order;
  });
  const bytes = (n: number) => formatBytes(n, i18n.language);

  const heading = (key: SortKey, label: string, numeric = true) => {
    const active = sort.key === key;
    return (
      <th
        scope="col"
        aria-sort={active ? (sort.desc ? "descending" : "ascending") : "none"}
        className={numeric ? "px-2 py-1.5 text-right" : "px-2 py-1.5 text-left"}
      >
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-row font-medium outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring"
          onClick={() =>
            setSort(active ? { key, desc: !sort.desc } : { key, desc: key !== "name" })
          }
        >
          {label}
          {active &&
            (sort.desc ? (
              <ArrowDownIcon aria-hidden className="size-3.5" />
            ) : (
              <ArrowUpIcon aria-hidden className="size-3.5" />
            ))}
        </button>
      </th>
    );
  };

  return (
    <section aria-labelledby="storage-projects" className="grid gap-2">
      <h2 id="storage-projects" className="font-semibold">
        {t("storage.projects.title")}
      </h2>
      <p className="text-muted-foreground text-sm">{t("storage.projects.shared")}</p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-muted-foreground">
            <tr className="border-b">
              {heading("name", t("storage.projects.name"), false)}
              {heading("inUseBytes", t("storage.projects.inUse"))}
              {heading("inTrashBytes", t("storage.projects.inTrash"))}
              {heading("assets", t("storage.projects.assets"))}
            </tr>
          </thead>
          <tbody>
            {sorted.map((project) => (
              <tr key={project.id} className="border-b last:border-b-0">
                <th scope="row" className="px-2 py-1.5 text-left font-normal">
                  <span className="flex items-center gap-2">
                    <span className="truncate font-medium">{project.name}</span>
                    {project.archivedAt && <Badge>{t("projects.archived")}</Badge>}
                  </span>
                </th>
                <td className="px-2 py-1.5 text-right tabular-nums">{bytes(project.inUseBytes)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">
                  {bytes(project.inTrashBytes)}
                </td>
                <td className="px-2 py-1.5 text-right tabular-nums">
                  {new Intl.NumberFormat(i18n.language).format(project.assets)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** "Storage" in a project's settings (ADR 0036), for project admins and global admins. */
export function ProjectStorageSection({ project }: { project: string }) {
  const { t, i18n } = useTranslation();
  const storage = useQuery({
    queryKey: [...STORAGE_KEY, "project", project],
    queryFn: async () =>
      unwrap(
        await client.api.GET("/projects/{project}/storage", { params: { path: { project } } }),
      ),
  });
  const bytes = (n: number) => formatBytes(n, i18n.language);
  return (
    <section aria-labelledby="project-storage-title" className="grid gap-3">
      <h2 id="project-storage-title" className="font-semibold text-xl">
        {t("storage.project.title")}
      </h2>
      {storage.isPending ? (
        <LoadingState rows={1} />
      ) : hardError(storage) ? (
        <ErrorState error={storage.error} onRetry={() => storage.refetch()} />
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            <Figure label={t("storage.projects.inUse")} value={bytes(storage.data.inUseBytes)} />
            <Figure
              label={t("storage.projects.inTrash")}
              value={bytes(storage.data.inTrashBytes)}
            />
            <Figure
              label={t("storage.project.files")}
              value={new Intl.NumberFormat(i18n.language).format(storage.data.files)}
            />
          </dl>
          <p className="text-muted-foreground text-sm">{t("storage.project.hint")}</p>
        </>
      )}
    </section>
  );
}

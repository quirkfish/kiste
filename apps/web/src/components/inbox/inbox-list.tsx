import { ASSET_TYPES, INBOX_SIDES, type InboxReason, type InboxSide } from "@kiste/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { CheckIcon, MessageSquareIcon, XIcon } from "lucide-react";
import { Tabs } from "radix-ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { blobUrl, projectsQuery } from "@/api";
import { Actor } from "@/components/actor";
import { TYPE_ICONS } from "@/components/asset-badges";
import { VersionWaveform } from "@/components/asset-card";
import { useProjectNew } from "@/components/cast/use-new";
import { ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import {
  entryTime,
  groupByDay,
  type InboxCounts,
  type InboxEntry,
  type InboxSearch,
  isNew,
  type Seen,
} from "@/lib/inbox";

const REASON_ICONS: Partial<Record<InboxReason, typeof CheckIcon>> = {
  fix_reported: CheckIcon,
  mentioned: MessageSquareIcon,
  open_thread: MessageSquareIcon,
  rejected: XIcon,
};

/** Warum ein Eintrag da ist, als Marke. „Behebt dein Feedback“ hebt sich ab, es ist der Anlass, genau hinzusehen. */
function ReasonChip({ reason, entry }: { reason: InboxReason; entry: InboxEntry }) {
  const { t } = useTranslation();
  const Icon = REASON_ICONS[reason];
  return (
    <span
      className={cn(
        "inline-flex h-[22px] w-fit items-center gap-1 whitespace-nowrap rounded-full px-2.5 font-medium text-xs",
        reason === "fix_reported" && "bg-card text-signal ring-1 ring-signal/30",
        reason === "rejected" && "bg-status-rejected text-status-rejected-fg",
        reason !== "fix_reported" &&
          reason !== "rejected" &&
          "bg-status-draft text-status-draft-fg",
      )}
    >
      {Icon && <Icon className="size-3" aria-hidden />}
      {t(`inbox.reason.${reason}`, { count: entry.counts?.total ?? 0 })}
    </span>
  );
}

/** Ein Set sieht aus wie ein Stapel: zwei Blätter schauen hinter der Vorschau hervor. */
const STACK =
  "shadow-[0_0_0_1px_var(--input),3px_-3px_0_0_var(--card),3px_-3px_0_1px_var(--input),6px_-6px_0_0_var(--card),6px_-6px_0_1px_var(--border)]";

/** Vorschau eines Eintrags; ohne Thumbnail (oder wenn es nicht lädt) steht das Symbol des Typs da. Sets mit Stapel-Optik. */
export function EntryPreview({ entry, className }: { entry: InboxEntry; className?: string }) {
  const [failed, setFailed] = useState<string>();
  const Icon = TYPE_ICONS[entry.type];
  const sha256 = entry.thumbnailSha256;
  const stack = entry.kind === "candidate_set";
  return (
    <span aria-hidden className={cn("shrink-0", stack && "mt-1.5 mr-1.5")}>
      <span
        className={cn(
          "relative grid place-items-center overflow-hidden rounded-lg bg-muted text-muted-foreground",
          stack ? STACK : "ring-1 ring-foreground/10",
          className ?? "size-13",
        )}
      >
        {sha256 && failed !== sha256 ? (
          <img
            src={blobUrl(sha256)}
            alt=""
            loading="lazy"
            decoding="async"
            onError={() => setFailed(sha256)}
            className="size-full object-cover"
          />
        ) : (
          <Icon className="size-5" />
        )}
        {/* Sets zeigen Kandidat 1 (wie das Thumbnail), Assets die aktuelle Version. */}
        {entry.type === "audio" && (stack || entry.currentVersion !== null) && (
          <VersionWaveform
            assetId={entry.assetId}
            number={stack ? 1 : (entry.currentVersion ?? 1)}
            thumbnail={sha256}
            className="inset-0 px-1 py-[20%]"
          />
        )}
      </span>
    </span>
  );
}

/** Eine Zeile: Vorschau, Name und Version (bei Sets „Set“), die Gründe, Urheber und Zeit; der Punkt „neu“ rechts oben. */
function Row({
  entry,
  search,
  selected,
  unseen,
}: {
  entry: InboxEntry;
  search: InboxSearch;
  selected: boolean;
  unseen: boolean;
}) {
  const { t, i18n } = useTranslation();
  const link = useRef<HTMLAnchorElement>(null);
  // Mit J und K wandert die Auswahl aus dem sichtbaren Bereich der Liste.
  useEffect(() => {
    if (selected) link.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);

  return (
    <li>
      <Link
        ref={link}
        to="/"
        search={{ ...search, entry: entry.ref }}
        // `Link` setzt „page“ selbst, wo die Adresse den Eintrag nennt; beim ersten, der nur gewählt gilt, tun wir es.
        aria-current={selected ? "page" : undefined}
        className={cn(
          "relative flex gap-3 rounded-[10px] px-3 py-2.5 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring",
          selected && "bg-signal/10 hover:bg-signal/10",
        )}
      >
        <EntryPreview entry={entry} />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex items-baseline gap-1.5">
            <span className="truncate font-semibold text-[14.5px]">{entry.name}</span>
            <span className="shrink-0 text-muted-foreground text-[12.5px]">
              {entry.kind === "candidate_set"
                ? t("inbox.setLabel")
                : t("inbox.version", { number: entry.currentVersion })}
            </span>
          </span>
          <span className="flex flex-wrap gap-1">
            {entry.reasons.map((reason) => (
              <ReasonChip key={reason} reason={reason} entry={entry} />
            ))}
          </span>
          <span className="flex items-center gap-1.5 text-muted-foreground text-[12.5px]">
            {entry.creator && (
              <>
                <Actor user={entry.creator} />
                <span className="truncate">{entry.creator.handle}</span>
                <span aria-hidden>·</span>
              </>
            )}
            <time dateTime={entry.changedAt} className="shrink-0">
              {entryTime(entry.changedAt, i18n.resolvedLanguage)}
            </time>
          </span>
        </span>
        {unseen && (
          <>
            <span aria-hidden className="absolute top-3.5 right-3 size-2 rounded-full bg-signal" />
            <span className="sr-only">{t("inbox.new")}</span>
          </>
        )}
      </Link>
    </li>
  );
}

/** Eine Auswahl im Kopf der Liste (native `<select>`: auf dem Handy mit dem Auswahldialog des Systems). */
function FilterSelect({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="h-8 min-w-0 flex-1 rounded-lg border border-input bg-card px-2 font-medium text-base outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 max-lg:h-11 lg:text-[13px]"
    >
      {children}
    </select>
  );
}

/** Filter nach Projekt (fragt der Server) und Typ (die Ansicht filtert, die API kennt ihn nicht). */
function Filters({
  search,
  onChange,
}: {
  search: InboxSearch;
  onChange: (patch: Partial<InboxSearch>) => void;
}) {
  const { t } = useTranslation();
  // Die Seitenleiste hat die Projekte schon geladen.
  const projects = useQuery(projectsQuery);
  const active = projects.data?.filter((p) => !p.archivedAt) ?? [];
  const known = !search.project || active.some((p) => p.slug === search.project);

  return (
    <fieldset className="flex min-w-0 gap-1.5">
      <legend className="sr-only">{t("inbox.filters.label")}</legend>
      <FilterSelect
        label={t("inbox.filters.project")}
        value={search.project ?? ""}
        onChange={(project) => onChange({ project: project || undefined })}
      >
        <option value="">{t("inbox.filters.anyProject")}</option>
        {active.map((project) => (
          <option key={project.id} value={project.slug}>
            {project.name}
          </option>
        ))}
        {!known && <option value={search.project}>{search.project}</option>}
      </FilterSelect>
      <FilterSelect
        label={t("inbox.filters.type")}
        value={search.type ?? ""}
        onChange={(type) => onChange({ type: ASSET_TYPES.find((one) => one === type) })}
      >
        <option value="">{t("inbox.filters.anyType")}</option>
        {ASSET_TYPES.map((type) => (
          <option key={type} value={type}>
            {t(`assets.type.${type}`)}
          </option>
        ))}
      </FilterSelect>
    </fieldset>
  );
}

function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded border border-b-2 bg-card px-1.5 py-1 font-mono text-[11px] text-muted-foreground leading-none">
      {children}
    </kbd>
  );
}

/**
 * Die Tasten der gewählten Ansicht, unten in der Liste (nur am Rechner; `?` zeigt sie alle): Ein Set kennt nur den Wechsel,
 * bei „Wartet auf Agenten“ gibt es kein Freigeben und Verwerfen. Ohne Einträge gibt es nichts zu bedienen.
 */
function KeyHints({ side, kind }: { side: InboxSide; kind: InboxEntry["kind"] | undefined }) {
  const { t } = useTranslation();
  if (!kind) return null;
  return (
    <p className="hidden flex-wrap items-center gap-x-4 gap-y-1 border-t px-4 py-2.5 text-[12.5px] text-muted-foreground lg:flex">
      <span>
        <Kbd>J</Kbd> <Kbd>K</Kbd> {t("inbox.hint.move")}
      </span>
      {kind === "asset" && side !== "agents" && (
        <>
          <span>
            <Kbd>F</Kbd> {t("inbox.hint.approve")}
          </span>
          <span>
            <Kbd>X</Kbd> {t("inbox.hint.reject")}
          </span>
        </>
      )}
      {kind === "asset" && (
        <span>
          <Kbd>C</Kbd> {t("inbox.hint.comment")}
        </span>
      )}
    </p>
  );
}

/** Unter den Einträgen: „Load more“, oder, wenn das Nachladen scheiterte, der Fehler mit „Try again“ (lädt noch einmal). */
function More({
  hasMore,
  loading,
  error,
  onLoadMore,
}: {
  hasMore: boolean;
  loading: boolean;
  error: Error | null;
  onLoadMore: () => void;
}) {
  const { t } = useTranslation();
  if (error) return <ErrorState error={error} onRetry={onLoadMore} />;
  if (!hasMore) return null;
  return (
    <Button
      variant="outline"
      className="mt-2 justify-self-center"
      disabled={loading}
      onClick={onLoadMore}
    >
      {t("sets.loadMore")}
    </Button>
  );
}

/**
 * Unter dem Leerzustand von „Wartet auf dich“ (ADR 0025, Abschnitt 2): die Projekte, in denen es Neues gibt, je mit Link auf
 * ihre Liste „Neu“ (`/p/<slug>?state=new`). Ohne Neues steht nichts da.
 */
function NewInProjects() {
  const { t } = useTranslation();
  const news = useProjectNew().items?.filter((item) => item.new > 0);
  const projects = useQuery(projectsQuery).data;
  if (!news?.length) return null;
  return (
    <div data-slot="new-in-projects" className="mt-2 grid gap-1 text-sm">
      <p className="font-medium">{t("inbox.empty.newIn")}</p>
      <ul className="grid gap-0.5">
        {news.map((item) => (
          <li key={item.projectId}>
            <Link
              to="/p/$project"
              params={{ project: item.projectSlug }}
              search={{ state: "new" }}
              className="inline-flex min-h-8 items-center text-primary underline-offset-4 hover:underline max-lg:min-h-11"
            >
              {t("inbox.empty.newInLink", {
                name: projects?.find((p) => p.slug === item.projectSlug)?.name ?? item.projectSlug,
                count: item.new,
              })}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Der Leerzustand der Liste (Schlüssel ohne `.title`/`.hint`): Ohne Projekt gibt es nichts zu erledigen und nichts zu
 * filtern, das geht vor; sonst die Filter, sonst die Seite. Die Ansage in `inbox-page.tsx` nimmt denselben.
 */
export function emptyKey(side: InboxSide, narrowed: boolean, noProjects: boolean) {
  if (noProjects) return "inbox.empty.noProjects";
  return narrowed ? "inbox.empty.filtered" : (`inbox.empty.${side}` as const);
}

/**
 * Die Liste links (am Handy die ganze Seite): Titel, die zwei Reiter „Wartet auf dich“ und „Wartet auf Agenten“ mit den
 * Zählern der API, die Filter und die Einträge, gruppiert nach Heute, Gestern und Früher. Alles Zustand steht in der
 * Adresse (`search`); `entries` sind die geladenen Einträge nach dem Filter des Typs.
 */
export function InboxList({
  side,
  search,
  onSearchChange,
  counts,
  entries,
  selected,
  seen,
  status,
  error,
  hasMore,
  loadingMore,
  moreError,
  onLoadMore,
  onRetry,
  noProjects = false,
  className,
}: {
  side: InboxSide;
  search: InboxSearch;
  onSearchChange: (search: InboxSearch) => void;
  counts: InboxCounts | undefined;
  entries: readonly InboxEntry[];
  selected: string | undefined;
  seen: Seen;
  status: "loading" | "error" | "ready";
  error: Error | null;
  hasMore: boolean;
  loadingMore: boolean;
  /** Der Fehler des letzten Nachladens, falls es scheiterte. */
  moreError: Error | null;
  onLoadMore: () => void;
  onRetry: () => void;
  /** Die Person ist keinem Projekt zugeordnet (`useNoProjects`): eigener Leerzustand statt „Alles erledigt“. */
  noProjects?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const narrowed = Boolean(search.project || search.type);
  const empty = emptyKey(side, narrowed, noProjects);
  const change = (patch: Partial<InboxSearch>) =>
    onSearchChange({ ...search, ...patch, entry: undefined });

  return (
    <section className={cn("flex min-h-0 flex-col", className)}>
      <Tabs.Root
        value={side}
        onValueChange={(value) =>
          // „Wartet auf dich“ ist die Standardsicht und steht nicht in der Adresse.
          change({ side: value === "agents" ? "agents" : value === "pile" ? "pile" : undefined })
        }
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className="grid gap-3 px-4 pt-4 pb-2.5">
          <div className="flex items-center gap-2">
            <h1 className="font-bold text-[19px] tracking-tight">{t("inbox.title")}</h1>
            <span className="ml-auto text-[12.5px] text-muted-foreground">
              {t("inbox.newestFirst")}
            </span>
          </div>
          <Tabs.List
            aria-label={t("inbox.lists")}
            className="flex gap-0.5 rounded-[10px] bg-secondary p-[3px]"
          >
            {INBOX_SIDES.map((one) => (
              <Tabs.Trigger
                key={one}
                value={one}
                className="inline-flex h-8 min-w-0 flex-1 items-center justify-center gap-1.5 max-lg:h-11 text-center leading-tight rounded-[7px] px-2 font-semibold text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-[state=active]:bg-card data-[state=active]:text-foreground data-[state=active]:shadow-xs"
              >
                {t(`inbox.tab.${one}`)} <span className="mono text-xs">{counts?.[one]}</span>
              </Tabs.Trigger>
            ))}
          </Tabs.List>
          <Filters search={search} onChange={change} />
        </div>
        <Tabs.Content
          value={side}
          className="min-h-0 flex-1 overflow-y-auto px-2 pb-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          {status === "loading" ? (
            <LoadingState rows={4} rowClassName="h-[76px]" className="px-1" />
          ) : status === "error" && error ? (
            <div className="px-1">
              <ErrorState error={error} onRetry={onRetry} />
            </div>
          ) : entries.length === 0 && moreError ? (
            // Der Typfilter fand auf den geladenen Seiten nichts, und die nächste ließ sich nicht laden: „Keine Treffer“ wäre falsch.
            <div className="px-1">
              <ErrorState error={moreError} onRetry={onLoadMore} />
            </div>
          ) : entries.length === 0 ? (
            <div className="grid justify-items-start gap-1 px-2 py-4">
              {/* Bleibt nach der letzten Entscheidung nichts übrig, geht der Fokus hierher. */}
              <h2 tabIndex={-1} data-inbox-focus className="font-semibold text-base outline-none">
                {t(`${empty}.title`)}
              </h2>
              {empty !== "inbox.empty.filtered" && (
                <p className="text-muted-foreground text-sm">{t(`${empty}.hint`)}</p>
              )}
              {empty === "inbox.empty.me" && <NewInProjects />}
              {narrowed && (
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-1"
                  onClick={() => change({ project: undefined, type: undefined })}
                >
                  {t("inbox.filters.reset")}
                </Button>
              )}
            </div>
          ) : (
            <section aria-label={t("inbox.entries")} className="grid gap-0.5">
              {groupByDay(entries).map(({ group, entries: own }) => (
                <div key={group}>
                  <h2 className="px-2 pt-3 pb-1 font-semibold text-muted-foreground text-xs uppercase tracking-wide">
                    {t(`inbox.group.${group}`)}
                  </h2>
                  <ul className="grid gap-0.5">
                    {own.map((entry) => (
                      <Row
                        key={entry.assetId}
                        entry={entry}
                        search={search}
                        selected={entry.ref === selected}
                        unseen={isNew(seen, side, entry)}
                      />
                    ))}
                  </ul>
                </div>
              ))}
              <More
                hasMore={hasMore}
                loading={loadingMore}
                error={moreError}
                onLoadMore={onLoadMore}
              />
            </section>
          )}
        </Tabs.Content>
      </Tabs.Root>
      <KeyHints side={side} kind={entries.find((entry) => entry.ref === selected)?.kind} />
    </section>
  );
}

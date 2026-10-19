import type { Asset, Candidate } from "@kiste/api";
import { NAME_MAX_LENGTH } from "@kiste/core";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { blobUrl, promoteTargetsQuery } from "@/api";
import { Field, FormError } from "@/components/form";
import { usePromote } from "@/components/sets/use-candidates";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { hardError } from "@/lib/errors";
import { useDebounced } from "@/lib/hooks";

type Mode = "new-asset" | "new-version";
/** Das gewählte Ziel für neue Versionen; der Name bleibt zu sehen, auch wenn eine neue Suche es nicht mehr findet. */
type Target = { id: string; name: string };

/** Ein gewählter Kandidat in der Liste: Nummer und, soweit da, ein kleines Vorschaubild. */
function Chosen({ candidate }: { candidate: Candidate }) {
  const { t } = useTranslation();
  return (
    <li className="flex items-center gap-1.5 rounded-md border py-0.5 pr-2 pl-0.5 text-xs">
      {candidate.thumbnailSha256 ? (
        <img
          src={blobUrl(candidate.thumbnailSha256)}
          alt=""
          loading="lazy"
          className="size-8 rounded object-cover"
        />
      ) : (
        <span aria-hidden className="size-8 rounded bg-muted" />
      )}
      {t("sets.candidate", { number: candidate.number })}
    </li>
  );
}

/** Suche nach dem Asset des Projekts, das neue Versionen bekommt: Ergebnisse als Auswahl (nur Assets, keine Sets). */
function TargetPicker({
  project,
  value,
  onChange,
}: {
  project: string;
  value: Target | undefined;
  onChange: (target: Target) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const q = useDebounced(query.trim());
  // Beim Tippen bleibt die vorige Liste stehen, bis die neue da ist.
  const targets = useQuery({
    ...promoteTargetsQuery(project, q),
    placeholderData: keepPreviousData,
  });

  return (
    <div className="grid gap-2 pl-6">
      <Field
        label={t("sets.promote.search")}
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        autoComplete="off"
        enterKeyHint="search"
      />
      {targets.isPending ? (
        <p role="status" className="text-muted-foreground text-sm">
          {t("common.loading")}
        </p>
      ) : hardError(targets) ? (
        <FormError error={targets.error} />
      ) : targets.data.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("sets.promote.noAssets")}</p>
      ) : (
        <fieldset className="grid max-h-48 gap-1 overflow-y-auto">
          <legend className="sr-only">{t("sets.promote.results")}</legend>
          {targets.data.map((asset) => (
            <label key={asset.id} className="flex min-h-8 items-center gap-2 text-sm">
              <input
                type="radio"
                name="target"
                className="size-4 accent-primary"
                checked={value?.id === asset.id}
                onChange={() => onChange({ id: asset.id, name: asset.name })}
              />
              <span className="min-w-0 break-words">{asset.name}</span>
              <span className="shrink-0 text-muted-foreground text-xs">
                {t(`assets.type.${asset.type}`)}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {value && (
        <p role="status" className="text-sm">
          {t("sets.promote.selected", { name: value.name })}
        </p>
      )}
    </div>
  );
}

/** Nach dem Übernehmen: Links zum Ziel-Asset und zu den neuen Versionen. */
function Promoted({ result }: { result: NonNullable<ReturnType<typeof usePromote>["data"]> }) {
  const { t } = useTranslation();
  const { asset, versions } = result;
  const params = { project: asset.projectSlug, asset: asset.slug };
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("sets.promote.doneTitle", { count: versions.length })}</DialogTitle>
        <DialogDescription>{t("sets.promote.doneDescription")}</DialogDescription>
      </DialogHeader>
      <p>
        <Link
          to="/p/$project/a/$asset"
          params={params}
          search={{ v: undefined }}
          className="font-medium underline"
        >
          {t("sets.promote.openAsset", { name: asset.name })}
        </Link>
      </p>
      <ul className="flex flex-wrap gap-2" aria-label={t("sets.promote.newVersions")}>
        {versions.map((version) => (
          <li key={version.id}>
            <Link
              to="/p/$project/a/$asset"
              params={params}
              search={{ v: version.number }}
              className="underline"
            >
              {t("assetDetail.versions.number", { number: version.number })}
            </Link>
          </li>
        ))}
      </ul>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button">{t("common.close")}</Button>
        </DialogClose>
      </DialogFooter>
    </>
  );
}

/** Inhalt des Dialogs; entsteht beim Öffnen neu, so beginnt jede Übernahme mit dem Vorschlag für den Namen. */
function PromoteContent({
  set,
  candidates,
  onPromoted,
}: {
  set: Asset;
  candidates: readonly Candidate[];
  onPromoted: () => void;
}) {
  const { t } = useTranslation();
  const promote = usePromote(set.id);
  const [mode, setMode] = useState<Mode>("new-asset");
  // Der Vorschlag: Name des Sets und Nummer des ersten Kandidaten.
  const [name, setName] = useState(() => `${set.name} ${candidates[0]?.number ?? ""}`.trim());
  const [target, setTarget] = useState<Target>();

  if (promote.data) return <Promoted result={promote.data} />;

  const ready = candidates.length > 0 && (mode === "new-asset" ? name.trim() !== "" : !!target);
  function submit() {
    if (!ready || promote.isPending) return;
    promote.mutate(
      {
        ids: candidates.map((candidate) => candidate.id),
        target:
          mode === "new-asset"
            ? { kind: "new-asset", name: name.trim() }
            : { kind: "new-version", assetId: target?.id ?? "" },
      },
      { onSuccess: onPromoted },
    );
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("sets.promote.title", { count: candidates.length })}</DialogTitle>
        <DialogDescription>{t("sets.promote.description")}</DialogDescription>
      </DialogHeader>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <fieldset className="grid gap-3">
          <legend className="sr-only">{t("sets.promote.target")}</legend>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="mode"
              className="size-4 accent-primary"
              checked={mode === "new-asset"}
              onChange={() => setMode("new-asset")}
            />
            {t("sets.promote.newAsset")}
          </label>
          {mode === "new-asset" && (
            <div className="pl-6">
              <Field
                label={t("sets.promote.name")}
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={NAME_MAX_LENGTH}
                required
                autoComplete="off"
              />
            </div>
          )}
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="mode"
              className="size-4 accent-primary"
              checked={mode === "new-version"}
              onChange={() => setMode("new-version")}
            />
            {t("sets.promote.newVersion")}
          </label>
          {mode === "new-version" && (
            <TargetPicker project={set.projectSlug} value={target} onChange={setTarget} />
          )}
        </fieldset>
        <div className="grid gap-1.5">
          <p className="font-medium text-sm">{t("sets.promote.order")}</p>
          {candidates.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t("sets.promote.none")}</p>
          ) : (
            <ol className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
              {candidates.map((candidate) => (
                <Chosen key={candidate.id} candidate={candidate} />
              ))}
            </ol>
          )}
          <p className="text-muted-foreground text-xs">{t("sets.promote.orderHint")}</p>
        </div>
        <FormError error={promote.error} scope="sets" />
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t("common.cancel")}
            </Button>
          </DialogClose>
          <Button type="submit" disabled={!ready || promote.isPending}>
            {t("sets.promote.submit")}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

/**
 * Dialog zum Übernehmen (F-22): die gewählten Kandidaten werden ein neues Asset (Name, vorbelegt mit Set und Nummer) oder neue
 * Versionen eines bestehenden Assets im selben Projekt (Suche, nur Assets, keine Sets), in der Reihenfolge der Auswahl; die
 * letzte wird die aktuelle Version. Danach stehen Links zum Ziel und zu den neuen Versionen da. `candidates` sind die
 * Kandidaten, die sich noch übernehmen lassen.
 */
export function PromoteDialog({
  set,
  candidates,
  open,
  onOpenChange,
  onPromoted,
}: {
  set: Asset;
  candidates: readonly Candidate[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Die Übernahme ist gelungen (die Auswahl ist verbraucht). */
  onPromoted: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <PromoteContent set={set} candidates={candidates} onPromoted={onPromoted} />
      </DialogContent>
    </Dialog>
  );
}

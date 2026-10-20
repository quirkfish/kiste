import type { Asset, Candidate } from "@kiste/api";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { blobUrl } from "@/api";
import { FormError } from "@/components/form";
import { PromoteForm } from "@/components/sets/promote-form";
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
import { canPromote, initialChoice, promoteBody } from "@/lib/promote";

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
  // Der Vorschlag: der Name des Sets ohne Laufangabe (#117), nie mit Kandidatennummer.
  const [choice, setChoice] = useState(() => initialChoice(set.name));

  if (promote.data) return <Promoted result={promote.data} />;

  const ready = candidates.length > 0 && canPromote(choice);
  function submit() {
    if (!ready || promote.isPending) return;
    promote.mutate(
      promoteBody(
        choice,
        candidates.map((candidate) => candidate.id),
      ),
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
        <PromoteForm project={set.projectSlug} value={choice} onChange={setChoice} />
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
 * Dialog zum Übernehmen (F-22), der Kurzweg aus dem Raster: die gewählten Kandidaten werden ein neues Asset (Name, vorbelegt mit dem Namen des Sets ohne Laufangabe, im Feld markiert) oder neue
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
      {/* Den Fokus nimmt das Feld für den Namen selbst (`PromoteForm`). */}
      <DialogContent className="sm:max-w-lg" onOpenAutoFocus={(event) => event.preventDefault()}>
        <PromoteContent set={set} candidates={candidates} onPromoted={onPromoted} />
      </DialogContent>
    </Dialog>
  );
}

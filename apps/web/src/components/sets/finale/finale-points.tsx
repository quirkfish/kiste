import type { Asset, Candidate } from "@kiste/api";
import { cn } from "cn";
import { CheckIcon, CrosshairIcon, XIcon } from "lucide-react";
import { type RefObject, useEffect, useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import { CommentEditor } from "@/components/comments/comment-editor";
import { PhoneSheet } from "@/components/phone-sheet";
import { DraftPinsProvider, type PointStore } from "@/components/pins/draft-pins";
import { PinHead } from "@/components/pins/pin-head";
import { PinDot } from "@/components/pins/pin-marker";
import { PinSnippet } from "@/components/pins/pin-snippet";
import type { PointHandle } from "@/components/pins/pins-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { type DraftPoint, draftPins, pointsOf } from "@/lib/draft-points";
import { useFocusReturn } from "@/lib/hooks";
import type { PointState } from "@/lib/improve";
import { type Anchor, anchorWhere } from "@/lib/pins";

/** Wie der Anker eines Punktes in die Sprache der Liste kommt: ein Bildpunkt hat einen Ausschnitt, eine Zeile nicht. */
type Kind = "image" | "model" | "text" | "other";

/** Ein Punkt in der Liste: Ausschnitt oder Marker, Ort und Text, dazu auf Wunsch sein Stand beim Senden. */
function PointItem({
  set,
  best,
  point,
  number,
  store,
  locked,
  status,
  onRemove,
}: {
  set: Asset;
  best: Candidate;
  point: DraftPoint;
  number: number;
  store: PointStore;
  locked: boolean;
  status?: PointState;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const item = useRef<HTMLLIElement>(null);
  const [pin] = draftPins(set, best, [point]);
  const selected = store.selected?.id === point.id;
  // Ein Klick auf den Marker holt den Fokus zum Punkt in der Liste (wie bei einem Thread im Panel).
  const focusRequest = selected && store.selected?.focus === "thread";
  useEffect(() => {
    if (!focusRequest) return;
    item.current?.scrollIntoView?.({ block: "nearest" });
    item.current?.focus({ preventScroll: true });
  }, [focusRequest]);
  if (!pin) return null;

  return (
    <li
      ref={item}
      tabIndex={-1}
      data-point={point.id}
      className={cn(
        "grid grid-cols-[56px_minmax(0,1fr)_auto] items-center gap-3 rounded-lg p-1 outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
        (selected || store.hovered === point.id) && "bg-muted",
      )}
      onPointerEnter={() => store.hover(point.id)}
      onPointerLeave={() => store.hover(null)}
    >
      {point.anchor.kind === "point" ? (
        <PinSnippet asset={set} version={best} anchor={point.anchor} number={number} state="open" />
      ) : (
        <PinDot number={number} state="open" className="mx-auto" />
      )}
      <div className="grid min-w-0 gap-0.5">
        <PinHead pin={{ ...pin, number }} shown={best.number} />
        <p className="whitespace-pre-wrap break-words font-semibold text-sm">{point.text}</p>
        {status?.status === "done" && (
          <p className="flex items-center gap-1 text-status-approved-fg text-xs">
            <CheckIcon className="size-3" aria-hidden />
            {t("finale.points.sent")}
          </p>
        )}
        {status?.status === "failed" && (
          <p role="alert" className="text-destructive text-xs">
            {t("finale.points.failed")}
          </p>
        )}
      </div>
      {!locked && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={t("finale.points.remove", { number })}
          onClick={onRemove}
        >
          <XIcon />
        </Button>
      )}
    </li>
  );
}

/**
 * Die Punkte am gewählten Kandidaten (F-26, ADR 0014): „Punkte an #11“, die Liste mit Ausschnitt, Ort und Text, der Knopf
 * **Punkt setzen** (`P`) und, wenn ein Ort gesetzt ist, der Editor für seinen Text. Es sind noch keine Kommentare: Erst
 * „Übernehmen & verbessern“ schickt sie an die neue Version. Mit `locked` (die Übernahme läuft oder ist gelungen) lassen sie
 * sich nicht mehr ändern; `statuses` zeigt dann je Punkt, ob er angekommen ist. `toolRef` ist das Werkzeug der Bühne des
 * Besten, das der Knopf auslöst; `kind` sagt, wo man den Punkt setzt (Bild, Modell, Text).
 */
export function FinalePoints({
  set,
  best,
  store,
  kind,
  toolRef,
  locked,
  statuses,
  onAnnounce,
}: {
  set: Asset;
  best: Candidate;
  store: PointStore;
  kind: Kind;
  toolRef: RefObject<PointHandle | null>;
  locked: boolean;
  statuses?: readonly PointState[];
  onAnnounce: (message: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const heading = useId();
  const points = pointsOf(store.drafts, best.number);
  const placing = store.drafts.placing?.candidate === best.number ? store.drafts.placing : null;
  const button = useRef<HTMLButtonElement>(null);
  // Ist der Text eingegeben (oder der Ort verworfen), geht der Fokus zum Knopf zurück.
  useFocusReturn(placing !== null, button);
  const next = points.length + 1;
  const where = (anchor: Anchor) => anchorWhere(t, anchor, i18n.resolvedLanguage);

  return (
    <DraftPinsProvider store={store} asset={set} shown={best} active>
      <section aria-labelledby={heading} className="grid gap-3 rounded-xl border bg-card p-4">
        <header className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
          <h2 id={heading} className="font-bold text-[15px]">
            {t("finale.points.title", { number: best.number })}
          </h2>
          <Badge className="bg-signal/10 text-signal">{points.length}</Badge>
          <p className="min-w-48 flex-1 text-muted-foreground text-[13px]">
            {t("finale.points.hint", { context: kind })}
          </p>
          {!locked && (kind === "image" || kind === "model") && (
            <Button
              ref={button}
              type="button"
              variant="outline"
              size="sm"
              className="ml-auto"
              aria-keyshortcuts="p"
              onClick={(event) => toolRef.current?.toggle(event.detail === 0)}
            >
              <CrosshairIcon />
              {t("finale.points.place")}
              <kbd
                aria-hidden
                className="ml-1 hidden rounded border bg-background/60 px-1 font-mono text-muted-foreground text-xs lg:inline"
              >
                P
              </kbd>
            </Button>
          )}
        </header>
        {placing && !locked && (
          <PhoneSheet label={t("finale.points.editorLabel", { number: next })}>
            <CommentEditor
              label={t("finale.points.editorLabel", { number: next })}
              project={set.projectSlug}
              hint={t("finale.points.editorHint", {
                number: next,
                candidate: best.number,
                place: where(placing.anchor),
              })}
              submitLabel={t("finale.points.add")}
              pending={false}
              error={null}
              onSubmit={(text) => {
                store.dispatch({ type: "add", text });
                onAnnounce(
                  t("finale.announce.pointAdded", { number: next, candidate: best.number }),
                );
              }}
              onCancel={() =>
                store.dispatch({ type: "place", candidate: best.number, anchor: null })
              }
            />
          </PhoneSheet>
        )}
        {points.length === 0 && !placing && (
          <p className="text-muted-foreground text-sm">{t("finale.points.empty")}</p>
        )}
        {points.length > 0 && (
          <ul className="m-0 grid list-none gap-2 p-0">
            {points.map((point, index) => (
              <PointItem
                key={point.id}
                set={set}
                best={best}
                point={point}
                number={index + 1}
                store={store}
                locked={locked}
                status={statuses?.[index]}
                onRemove={() => {
                  store.dispatch({ type: "remove", candidate: best.number, id: point.id });
                  onAnnounce(t("finale.announce.pointRemoved", { number: index + 1 }));
                }}
              />
            ))}
          </ul>
        )}
      </section>
    </DraftPinsProvider>
  );
}

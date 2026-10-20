import type { Asset, Candidate } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { cn } from "cn";
import { BanIcon, CheckIcon, PencilLineIcon, RefreshCwIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { meQuery } from "@/api";
import { FormError } from "@/components/form";
import type { Improve } from "@/components/sets/finale/use-improve";
import { NoneConfirm } from "@/components/sets/outcome-dialog";
import { AgentReads, OutcomeForm } from "@/components/sets/outcome-form";
import { PromoteForm } from "@/components/sets/promote-form";
import { usePromote, useSetOutcome } from "@/components/sets/use-candidates";
import { useShortcuts } from "@/components/shortcuts";
import { Button } from "@/components/ui/button";
import { readsOutcome, readsPromote, readsThreads } from "@/lib/agent-reads";
import {
  blocker,
  DECISIONS,
  type DecisionKind,
  isConfirmKey,
  newDraft,
  type OutcomeDraft,
  outcomeInput,
} from "@/lib/decision";
import type { DraftPoint } from "@/lib/draft-points";
import { initialChoice, promoteBody, promoteTarget } from "@/lib/promote";

const ICONS = {
  promote: CheckIcon,
  improve: PencilLineIcon,
  refine: RefreshCwIcon,
  none: BanIcon,
} as const;

/** Ein Weg zum Entscheiden: Auswahlknopf mit Titel und einem Satz, darunter (wenn gewählt) das, was dazugehört. */
function Option({
  kind,
  index,
  selected,
  disabled,
  title,
  text,
  onSelect,
  children,
}: {
  kind: DecisionKind;
  index: number;
  selected: boolean;
  disabled: boolean;
  title: string;
  text: string;
  /**
   * `byPointer`: gewählt per Maus oder Kürzel, dann nimmt das Formular den Fokus; die Pfeiltasten im Auswahlfeld behalten
   * ihn. Ohne Angabe (`onChange`) bleibt, was der Klick dazu gesagt hat.
   */
  onSelect: (kind: DecisionKind, byPointer?: boolean) => void;
  children?: ReactNode;
}) {
  const Icon = ICONS[kind];
  return (
    <div
      data-decision={kind}
      className={cn(
        "rounded-xl border-[1.5px] bg-card p-3",
        selected ? "border-signal bg-signal/5" : "hover:border-muted-foreground/50",
      )}
    >
      <label className="flex cursor-pointer items-start gap-3 has-disabled:cursor-not-allowed has-disabled:opacity-60">
        <input
          type="radio"
          name="decision"
          className="mt-0.5 size-[18px] shrink-0 accent-signal"
          checked={selected}
          disabled={disabled}
          aria-keyshortcuts={String(index + 1)}
          onChange={() => onSelect(kind)}
          // Ein Pfeil im Auswahlfeld löst auch einen Klick aus, aber ohne Zähler (`detail` 0): Nur die Maus nimmt den Fokus mit.
          // `onClick` kommt vor `onChange` (React reiht es so ein): Der Klick sagt es, die Änderung setzt nur die Wahl.
          onClick={(event) => onSelect(kind, event.detail > 0)}
        />
        <span className="grid min-w-0 flex-1 gap-1">
          <span className="flex items-center gap-2 font-bold text-[14.5px]">
            <Icon className="size-4" aria-hidden />
            {title}
            <kbd
              aria-hidden
              className="mono ml-auto hidden rounded border px-1 font-normal text-muted-foreground text-xs lg:inline"
            >
              {index + 1}
            </kbd>
          </span>{" "}
          <span className="text-[13px] text-muted-foreground">{text}</span>
        </span>
      </label>
      {selected && children && <div className="mt-3 grid gap-3 pl-[30px]">{children}</div>}
    </div>
  );
}

/**
 * Die Entscheidung im Finale (F-25, F-26, ADR 0014): vier Wege mit je einem Satz, was danach geschieht, und einer Vorschau
 * dessen, was der Agent liest. **Übernehmen** und **Übernehmen & verbessern** fragen nach Name und Ziel (`PromoteForm`, der
 * Vorschlag ist der Name des Sets ohne Laufangabe), **Neuer Lauf** und **Keiner passt** nach Gründen und Notiz
 * (`OutcomeForm`; bei „Keiner passt“ ist „Alle offenen verwerfen“ angekreuzt, und eine Rückfrage kommt vor dem Absenden).
 * Unten steht die eine Schaltfläche; `⌘↵` löst sie aus, die Tasten `1` bis `4` wählen den Weg. Nach „Übernehmen“ geht es zum
 * Asset, nach einem Ausgang zurück zum Kontaktabzug, wo das Set ihn zeigt. Bei „verbessern“ bleibt die Übernahme bestehen,
 * wenn ein Punkt nicht ankommt: Dann steht „Erneut versuchen“ da und wiederholt nur das Fehlende.
 */
export function DecisionPanel({
  set,
  agent,
  best,
  points,
  favorites,
  openCount,
  improve,
}: {
  set: Asset;
  /** Der Name dessen, der liest (der Ersteller des Sets). */
  agent: string;
  /** Der gewählte Beste; ohne ihn geht kein Übernehmen. */
  best: Candidate | undefined;
  /** Die Punkte am Besten. */
  points: readonly DraftPoint[];
  /** Alle Favoriten des Sets: die Basis eines neuen Laufs. */
  favorites: readonly Candidate[];
  /** Die Kandidaten ohne Markierung, die „Alle offenen verwerfen“ trifft. */
  openCount: number;
  improve: Improve;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const me = useQuery(meQuery).data;
  const promote = usePromote(set.id);
  const outcome = useSetOutcome(set.id);
  const [decision, setDecision] = useState<DecisionKind>();
  const [focusForm, setFocusForm] = useState(false);
  const [choice, setChoice] = useState(() => initialChoice(set.name));
  const [drafts, setDrafts] = useState<Record<"refine" | "none", OutcomeDraft>>({
    refine: newDraft("refine"),
    none: newDraft("none"),
  });
  const [asking, setAsking] = useState(false);

  const handle = me?.handle ?? "you";
  const basis = favorites.map((favorite) => favorite.number);
  const target = promoteTarget(choice, set.projectSlug);
  const stuck = improve.state?.promoted !== undefined;
  const pending = promote.isPending || improve.running || outcome.isPending;
  const blocked = decision && blocker(decision, { best, choice, points: points.length });
  const ready = decision !== undefined && !blocked && !pending;
  const sentPoints = improve.state?.points ?? [];
  const failed = sentPoints.filter((point) => point.status === "failed").length;

  function select(kind: DecisionKind, byPointer?: boolean) {
    if (stuck) return;
    if (byPointer !== undefined) setFocusForm(byPointer);
    setDecision(kind);
  }

  const goToAsset = (asset: { projectSlug: string; slug: string }) =>
    router.navigate({
      to: "/p/$project/a/$asset",
      params: { project: asset.projectSlug, asset: asset.slug },
      search: { v: undefined },
    });
  const goToSet = () =>
    router.navigate({
      to: "/p/$project/sets/$set",
      params: { project: set.projectSlug, set: set.slug },
      search: { c: undefined, mark: undefined, size: undefined },
    });

  async function sendOutcome(kind: "refine" | "none") {
    try {
      await outcome.mutateAsync(outcomeInput(kind, drafts[kind], openCount));
      setAsking(false);
      await goToSet();
    } catch {
      // Der Fehler steht im Formular bzw. in der Rückfrage (`outcome.error`).
    }
  }

  /** Übernimmt und schickt die Punkte; ein zweiter Aufruf setzt fort (der Knopf „Erneut versuchen“), auch wenn der Kandidat nun übernommen ist. */
  async function sendImprove() {
    if (!best) return;
    const result = await improve.run(
      promoteBody(choice, [best.id]),
      points.map(({ anchor, text }) => ({ anchor, text })),
    );
    // Sind alle Punkte angekommen, geht es zum Asset; sonst bleibt die Ansicht mit „Erneut versuchen“ stehen.
    if (result.promoted && result.points.every((point) => point.status === "done")) {
      await goToAsset(result.promoted.asset);
    }
  }

  async function confirm() {
    if (!ready || !decision) return;
    switch (decision) {
      case "promote":
        if (!best) return;
        try {
          const result = await promote.mutateAsync(promoteBody(choice, [best.id]));
          await goToAsset(result.asset);
        } catch {
          // Der Fehler steht im Formular (`promote.error`).
        }
        return;
      case "improve":
        return sendImprove();
      case "refine":
        return sendOutcome("refine");
      case "none":
        return setAsking(true);
    }
  }

  // `⌘↵` bestätigt die Entscheidung, auch aus der Notiz. Wer in einem Editor oder Dialog steht, behält seine Taste: Der
  // Editor eines Punktes schickt dann nur diesen ab (er hat die Taste behandelt), und ein Dialog hat eine eigene Bestätigung.
  const latest = useRef(confirm);
  latest.current = confirm;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isConfirmKey(event)) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      event.preventDefault();
      void latest.current();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  useShortcuts(
    stuck
      ? []
      : DECISIONS.map((kind, index) => ({
          key: String(index + 1),
          description: `finale.shortcuts.${kind}`,
          handler: () => select(kind, true),
        })),
  );

  const version = target?.version ?? 1;
  const promoteText = (): string => {
    if (!best || !target) return t("finale.decision.promote.text", { context: "none", agent });
    return choice.mode === "new-asset"
      ? t("finale.decision.promote.text", {
          context: "asset",
          number: best.number,
          name: choice.name.trim(),
          agent,
        })
      : t("finale.decision.promote.text", {
          context: "version",
          number: best.number,
          name: choice.target?.name,
          version,
          agent,
        });
  };

  const promoteBlock = (
    <>
      <PromoteForm
        project={set.projectSlug}
        value={choice}
        onChange={setChoice}
        autoFocus={focusForm}
      />
      <FormError error={promote.error ?? improve.state?.promoteError ?? null} scope="sets" />
    </>
  );
  const submitLabel = (() => {
    switch (decision) {
      case "promote":
        return best
          ? t("finale.decision.submit.promote", { number: best.number })
          : t("finale.decision.promote.title");
      case "improve":
        return t("finale.decision.submit.improve", { count: points.length });
      case "refine":
        return t("sets.outcome.refine.submit");
      case "none":
        return t("sets.outcome.none.submit");
      default:
        return t("finale.decision.submit.choose");
    }
  })();
  const hint = blocked
    ? t(
        blocked === "target"
          ? `finale.blocker.${choice.mode === "new-asset" ? "targetAsset" : "targetVersion"}`
          : `finale.blocker.${blocked}`,
      )
    : undefined;

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto p-4 max-lg:overflow-visible">
        <div className="grid content-start gap-2.5">
          <div className="grid gap-0.5 pb-1 max-lg:pr-11">
            <h2 className="font-bold text-[19px]">{t("finale.decision.title")}</h2>
            <p className="text-[13px] text-muted-foreground">
              {t("finale.decision.subtitle", { agent })}
            </p>
          </div>
          <fieldset className="m-0 grid min-w-0 gap-2 border-0 p-0">
            <legend className="sr-only">{t("finale.decision.legend")}</legend>
            <Option
              kind="promote"
              index={0}
              selected={decision === "promote"}
              disabled={stuck}
              title={t("finale.decision.promote.title")}
              text={promoteText()}
              onSelect={select}
            >
              {promoteBlock}
              {best && target && (
                <AgentReads
                  agent={agent}
                  lines={readsPromote(best.number, `${target.ref} v${version}`)}
                />
              )}
            </Option>
            <Option
              kind="improve"
              index={1}
              selected={decision === "improve"}
              disabled={stuck}
              title={t("finale.decision.improve.title")}
              text={t("finale.decision.improve.text", {
                context: points.length > 0 ? undefined : "none",
                count: points.length,
                agent,
              })}
              onSelect={select}
            >
              {promoteBlock}
              {points.length > 0 && (
                <AgentReads agent={agent} lines={readsThreads(handle, version, points)} />
              )}
            </Option>
            <Option
              kind="refine"
              index={2}
              selected={decision === "refine"}
              disabled={stuck}
              title={t("sets.outcome.refine.title")}
              text={
                basis.length > 0
                  ? t("sets.outcome.refine.description", {
                      agent,
                      numbers: basis.map((number) => `#${number}`).join(" "),
                    })
                  : t("sets.outcome.refine.noBasis", { agent })
              }
              onSelect={select}
            >
              <OutcomeForm
                kind="refine"
                agent={agent}
                value={drafts.refine}
                openCount={openCount}
                autoFocus={focusForm}
                onChange={(draft) => setDrafts({ ...drafts, refine: draft })}
              />
              <AgentReads
                agent={agent}
                lines={readsOutcome(handle, { kind: "refine", basis, ...drafts.refine })}
              />
              <FormError error={asking ? null : outcome.error} scope="sets.outcome" />
            </Option>
            <Option
              kind="none"
              index={3}
              selected={decision === "none"}
              disabled={stuck}
              title={t("sets.outcome.none.title")}
              text={
                drafts.none.rejectAll && openCount > 0
                  ? t("sets.outcome.none.description", {
                      context: "reject",
                      count: openCount,
                      agent,
                    })
                  : t("sets.outcome.none.description", { agent })
              }
              onSelect={select}
            >
              <OutcomeForm
                kind="none"
                agent={agent}
                value={drafts.none}
                openCount={openCount}
                autoFocus={focusForm}
                onChange={(draft) => setDrafts({ ...drafts, none: draft })}
              />
              <AgentReads
                agent={agent}
                lines={readsOutcome(handle, { kind: "none", basis, ...drafts.none })}
              />
              <FormError error={asking ? null : outcome.error} scope="sets.outcome" />
            </Option>
          </fieldset>
          {improve.state?.promoted && (
            <div
              role={failed > 0 ? "alert" : "status"}
              className="grid gap-2 rounded-xl border bg-muted/50 p-3 text-sm"
            >
              <p className="font-semibold">
                {t("finale.improve.promoted", {
                  ref: improve.state.promoted.asset.ref,
                  version: improve.state.promoted.versions.at(-1)?.number,
                })}
              </p>
              <p>
                {failed > 0
                  ? t("finale.improve.failed", { count: failed, total: sentPoints.length })
                  : t("finale.improve.sending")}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={improve.running}
                  onClick={() => void sendImprove()}
                >
                  {t("common.retry")}
                </Button>
                <Button asChild type="button" size="sm" variant="outline">
                  <Link
                    to="/p/$project/a/$asset"
                    params={{
                      project: improve.state.promoted.asset.projectSlug,
                      asset: improve.state.promoted.asset.slug,
                    }}
                    search={{ v: undefined }}
                  >
                    {t("finale.improve.open", { ref: improve.state.promoted.asset.ref })}
                  </Link>
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
      <div className="grid flex-none gap-2 border-t bg-card p-4 pb-4 max-lg:sticky max-lg:bottom-0 max-lg:pb-[max(1rem,env(safe-area-inset-bottom))]">
        <Button
          type="button"
          className="h-12 w-full text-[15px] max-lg:h-14"
          aria-keyshortcuts="Control+Enter Meta+Enter"
          disabled={!ready || stuck}
          onClick={() => void confirm()}
        >
          {pending ? t("finale.decision.pending") : submitLabel}
          {!pending && (
            <kbd
              aria-hidden
              className="mono ml-1 hidden rounded border border-primary-foreground/40 px-1 font-normal text-xs lg:inline"
            >
              ⌘↵
            </kbd>
          )}
        </Button>
        {hint && <p className="text-center text-muted-foreground text-xs">{hint}</p>}
        <Link
          to="/p/$project/sets/$set"
          params={{ project: set.projectSlug, set: set.slug }}
          search={{ c: undefined, mark: undefined, size: undefined }}
          className="mx-auto inline-flex min-h-6 items-center text-muted-foreground text-[13px] underline underline-offset-3 hover:text-foreground max-lg:min-h-11"
        >
          {t("finale.decision.back")}
        </Link>
      </div>
      <NoneConfirm
        open={asking}
        onOpenChange={setAsking}
        agent={agent}
        rejectCount={drafts.none.rejectAll ? openCount : 0}
        pending={outcome.isPending}
        error={asking ? outcome.error : null}
        onConfirm={() => void sendOutcome("none")}
      />
    </>
  );
}

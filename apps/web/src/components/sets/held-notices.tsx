import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouteContext, useRouter } from "@tanstack/react-router";
import { XIcon } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { COMMENTS_KEY, refreshAfterJobs, STATUS_KEY } from "@/api";
import { heldActions, useHeldActions } from "@/components/sets/held";
import { Button } from "@/components/ui/button";
import { errorText, isVersionChanged } from "@/lib/errors";
import {
  type HeldAction,
  type HeldTarget,
  heldLabel,
  noticesOf,
  targetName,
  unknownTarget,
} from "@/lib/held-actions";

/** The link of a failed notice to the action's target. */
function ToTarget({ target }: { target: HeldTarget }): ReactNode {
  const { t } = useTranslation();
  switch (target.kind) {
    case "set":
      return (
        <Link
          to="/p/$project/sets/$set"
          params={{ project: target.projectSlug, set: target.slug }}
          search={{ c: undefined, size: undefined }}
        >
          {t("sets.held.toSet")}
        </Link>
      );
    case "asset":
      return (
        <Link
          to="/p/$project/a/$asset"
          params={{ project: target.projectSlug, asset: target.slug }}
          search={{ v: target.version }}
        >
          {t("sets.held.toAsset")}
        </Link>
      );
    case "project":
      return (
        <Link to="/p/$project" params={{ project: target.slug }}>
          {t("sets.held.toProject")}
        </Link>
      );
    default:
      return unknownTarget(target);
  }
}

/** Under which key are the error texts that fit the target (otherwise the general ones)? */
function errorScope(target: HeldTarget): string | undefined {
  switch (target.kind) {
    case "set":
      return "sets.held";
    case "asset":
      return "status";
    case "project":
      return undefined;
    default:
      return unknownTarget(target);
  }
}

/**
 * Before a notice that has focus disappears (closed, undone), focus moves on: to the next notice, otherwise back to
 * where it was before it entered the notices (`returnTo`). Without that it would fall to the page's start.
 */
function moveFocusFrom(notice: HTMLElement | null, returnTo: RefObject<HTMLElement | null>) {
  if (!notice?.contains(document.activeElement)) return;
  const region = notice.parentElement;
  const next = [...(region?.querySelectorAll<HTMLElement>('[data-slot="held-notice"]') ?? [])]
    .filter((other) => other !== notice)
    .at(-1)
    ?.querySelector<HTMLElement>("button, a");
  const back = returnTo.current?.isConnected ? returnTo.current : null;
  (next ?? back)?.focus();
}

function Notice({
  action,
  more,
  returnTo,
}: {
  action: HeldAction;
  more: number;
  returnTo: RefObject<HTMLElement | null>;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const element = useRef<HTMLDivElement>(null);
  const { target, state, result } = action;

  function dismiss() {
    moveFocusFrom(element.current, returnTo);
    heldActions.dismiss(action.id);
  }

  function undo() {
    moveFocusFrom(element.current, returnTo);
    const undone = heldActions.undo(action.id);
    // Back to the set that was acted on: you usually want to decide it differently right away.
    if (undone && router.state.location.href !== undone.from) router.history.push(undone.from);
  }

  return (
    <div
      ref={element}
      data-slot="held-notice"
      data-state={state}
      className="pointer-events-auto flex max-w-full items-center gap-2 rounded-xl border bg-card py-1.5 pr-1.5 pl-4 text-sm shadow-lg"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <p className="min-w-0 break-words">
          {state === "failed" && (
            <span className="font-semibold text-destructive">{t("sets.held.failed")}: </span>
          )}
          <span className="font-semibold">{heldLabel(t, action)}</span>
          <span className="text-muted-foreground"> · {targetName(target)}</span>
          {state === "sending" && (
            <span className="text-muted-foreground"> · {t("sets.held.sending")}</span>
          )}
          {more > 0 && (
            <span data-slot="held-more" className="text-muted-foreground">
              {" "}
              · {t("sets.held.more", { count: more })}
            </span>
          )}
        </p>
        {state === "failed" && action.error && (
          <p className="basis-full text-muted-foreground text-xs">
            {errorText(t, action.error, errorScope(target))}
          </p>
        )}
        {state === "held" && (
          <Button type="button" variant="outline" size="sm" onClick={undo}>
            {t("sets.held.undo")}
          </Button>
        )}
        {state === "failed" && (
          <>
            <Button asChild variant="outline" size="sm">
              <ToTarget target={target} />
            </Button>
            {/* If the shown version no longer belongs to the pick, a second attempt would fail the same way. */}
            {!isVersionChanged(action.error) && (
              <Button type="button" size="sm" onClick={() => void heldActions.retry(action.id)}>
                {t("sets.held.retry")}
              </Button>
            )}
          </>
        )}
        {state === "done" && result && "unbuilt" in result && (
          <p data-slot="unbuilt" className="basis-full text-muted-foreground text-xs">
            {t("sets.raw.unbuilt")}
          </p>
        )}
        {state === "done" && result && !("unbuilt" in result) && (
          <Button asChild variant="outline" size="sm">
            <Link
              to="/p/$project/a/$asset"
              params={{ project: result.projectSlug, asset: result.slug }}
              search={{ v: result.version }}
              onClick={() => heldActions.dismiss(action.id)}
            >
              {t("sets.held.openAsset")}
            </Link>
          </Button>
        )}
      </div>
      {(state === "failed" || state === "done") && (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t("common.close")}
          onClick={dismiss}
        >
          <XIcon />
        </Button>
      )}
    </div>
  );
}

/**
 * The notices for held actions at the top edge (ADR 0020; "mark all seen" ADR 0025: "Marked as seen · project · Undo",
 * on failure with "To the project"). For actions on candidate sets: "Taken: #3 · set · Undo" while the action is
 * pending; afterwards briefly "Open asset", or, for an unbuilt pick of a raw set, that the asset stays until the agent
 * has built a new version (ADR 0021); on failure the notice stays with "To the set" and "Try again" until dismissed. If
 * several are pending, only the newest is shown, with "+n more"; of failed ones at most three (`noticesOf`). The region
 * is `aria-live`, so new notices and their changes (sent, failed) are announced. Closing a notice that has focus moves
 * focus to the next notice or back to where it came from.
 * Mounted once over the whole app; the actions belong to the signed-in person (`claim`).
 *
 * When someone leaves the page, pending actions are sent immediately: on `pagehide` (reload, closing the tab) and
 * already when the page is hidden (`visibilitychange`). On phones that is often the last event: switching or locking
 * the app fires no `pagehide`, timers stop in the background, and a discarded tab never hears anything again. In
 * exchange, "Undo" also ends when switching tabs. After every attempt lists, sets, comments and status reload.
 */
export function HeldNotices() {
  const actions = useHeldActions();
  const queryClient = useQueryClient();
  const { me } = useRouteContext({ from: "/_app" });
  // Where focus was before it entered the notices (Tab, a click on a button).
  const returnTo = useRef<HTMLElement | null>(null);
  const region = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = region.current;
    const entered = (event: FocusEvent) => {
      const from = event.relatedTarget;
      if (from instanceof HTMLElement && !element?.contains(from)) returnTo.current = from;
    };
    element?.addEventListener("focusin", entered);
    return () => element?.removeEventListener("focusin", entered);
  }, []);

  useEffect(() => heldActions.claim(me.id), [me.id]);

  useEffect(() => {
    const leave = () => void heldActions.flush();
    const hidden = () => {
      if (document.visibilityState === "hidden") leave();
    };
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", hidden);
    const stop = heldActions.onSettled((action) => {
      const refreshed = refreshAfterJobs(queryClient);
      void queryClient.invalidateQueries({ queryKey: COMMENTS_KEY });
      void queryClient.invalidateQueries({ queryKey: STATUS_KEY });
      // "Mark all seen" has no success notice: only once the cast and counts have reloaded does the views' "all seen"
      // state end (`useProjectNew`); otherwise the old counts would briefly jump back, and a freshly uploaded asset
      // would stay invisible until the notice ended.
      if (action.kind === "seen" && action.state === "done") {
        void refreshed.then(() => heldActions.dismiss(action.id));
      }
    });
    return () => {
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", hidden);
      stop();
    };
  }, [queryClient]);

  return (
    // No `role="status"`: that is the role of loading indicators, and a finished page should have none.
    <div
      aria-live="polite"
      data-slot="held-notices"
      ref={region}
      className="pointer-events-none fixed inset-x-0 top-[max(0.5rem,env(safe-area-inset-top))] z-50 flex flex-col items-center gap-2 px-2"
    >
      {noticesOf(actions).map(({ action, more }) => (
        <Notice key={action.id} action={action} more={more} returnTo={returnTo} />
      ))}
    </div>
  );
}

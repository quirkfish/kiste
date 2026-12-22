import { unwrap } from "@quirkfish/kiste-api";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouteContext } from "@tanstack/react-router";
import { KeyRoundIcon, LogOutIcon, SettingsIcon, TagIcon, UserRoundIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { client, meQuery } from "@/api";
import { GitHubIcon } from "@/components/brand";
import { heldActions } from "@/components/sets/held";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useUploadQueue, useUploadsActive } from "@/components/uploads/use-uploads";
import { RELEASE_URL, SOURCE_URL, VERSION } from "@/lib/about";
import { errorText } from "@/lib/errors";
import { createResumeStore } from "@/lib/resume-store";

/**
 * Menu of the signed-in person at the foot of the sidebar (ADR 0029, section 1): administration (global admins only;
 * one entry, with users, agents and audit log as tabs there), tokens, account (with password) and sign-out, with a
 * confirmation while uploads are running; last the repository and the running version with its release notes. On phones it sits at the foot of the drawer.
 */
export function UserMenu() {
  const { t } = useTranslation();
  const { me } = useRouteContext({ from: "/_app" });
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const queue = useUploadQueue();
  const uploading = useUploadsActive();
  const [confirming, setConfirming] = useState(false);
  /**
   * Sign-out failed: why, whether uploads had already been cancelled, and whether it was a held action on a set that
   * did not arrive (then you are still signed in).
   */
  const [failure, setFailure] = useState<{
    error: Error;
    cancelled: boolean;
    held?: boolean;
  } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  async function logout() {
    setConfirming(false);
    setFailure(null);
    // First cancel all uploads and discard their state on the server while the session is still valid (afterwards the
    // server would answer 401 and the upload would be left behind); at most 5 seconds, an error here does not stop sign-out.
    const cancelled =
      Boolean(failure?.cancelled) || queue.getSnapshot().some((upload) => upload.status !== "done");
    await settleWithin(queue.cancelAll(), DISCARD_TIMEOUT_MS);
    // Held actions on candidate sets go out first while the session is still valid (ADR 0020), and whatever is already
    // in flight arrives first; at most 5 seconds. If one fails, you stay signed in: after sign-out nobody could retry
    // it. Its notice is shown at the top; a second sign-out forgets it.
    const pending = new Set(
      heldActions
        .getSnapshot()
        .filter((action) => action.state === "held" || action.state === "sending")
        .map((action) => action.id),
    );
    await settleWithin(heldActions.flush(), DISCARD_TIMEOUT_MS);
    const lost = heldActions
      .getSnapshot()
      .find((action) => pending.has(action.id) && action.state === "failed");
    if (lost?.error) {
      setFailure({ error: lost.error, cancelled, held: true });
      return;
    }
    // 401: the session had already ended; that also counts as signed out.
    try {
      const result = await client.api.POST("/auth/logout");
      if (result.response.status !== 401) unwrap(result);
    } catch (error) {
      // You stay signed in; the uploads are already cancelled by then, and the message says so.
      setFailure({ error: error instanceof Error ? error : new Error(String(error)), cancelled });
      return;
    }
    createResumeStore({ userId: me.id }).clear();
    heldActions.clear();
    queryClient.clear();
    queryClient.setQueryData(meQuery.queryKey, null);
    await navigate({ to: "/login", search: {} });
  }

  /** After a dialog, focus returns to the menu: its item no longer exists on close. */
  const focusTrigger = (event: Event) => {
    event.preventDefault();
    trigger.current?.focus();
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            ref={trigger}
            variant="ghost"
            aria-label={t("userMenu.label")}
            className="h-auto min-h-11 min-w-0 shrink flex-1 justify-start gap-2.5 px-1.5 py-1 lg:min-h-10"
          >
            {/* Humans are circles, agents rounded squares: the shape carries the distinction. */}
            <span
              aria-hidden
              className="grid size-[30px] shrink-0 place-items-center rounded-full bg-primary font-semibold text-primary-foreground"
            >
              {Array.from(me.name)[0]?.toUpperCase()}
            </span>
            <span className="grid min-w-0 text-left leading-tight">
              <span className="truncate font-semibold">{me.name}</span>
              <span className="truncate font-normal text-muted-foreground text-xs">
                @{me.handle}
              </span>
            </span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" className="w-60">
          <DropdownMenuLabel className="grid">
            <span className="truncate">{me.name}</span>
            <span className="truncate font-normal text-muted-foreground text-xs">@{me.handle}</span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          {/* Administration only for global admins; the route and the server block it too (ADR 0008). */}
          {me.isAdmin && (
            <>
              <DropdownMenuItem asChild>
                <Link to="/admin">
                  <SettingsIcon aria-hidden />
                  {t("userMenu.admin")}
                </Link>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuItem asChild>
            <Link to="/tokens">
              <KeyRoundIcon aria-hidden />
              {t("userMenu.tokens")}
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link to="/account">
              <UserRoundIcon aria-hidden />
              {t("userMenu.account")}
            </Link>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {/* With uploads running only after confirmation: signing out would cancel them. */}
          <DropdownMenuItem onSelect={() => (uploading ? setConfirming(true) : void logout())}>
            <LogOutIcon aria-hidden />
            {t("userMenu.logout")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <a href={SOURCE_URL} target="_blank" rel="noreferrer">
              <GitHubIcon />
              {t("about.github")}
            </a>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <a href={RELEASE_URL} target="_blank" rel="noreferrer">
              <TagIcon aria-hidden />
              {t("about.version", { version: VERSION })}
            </a>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent
          // The menu is already closed when this opens and its item is gone: focus would not return otherwise.
          onCloseAutoFocus={focusTrigger}
        >
          <DialogHeader>
            <DialogTitle>{t("userMenu.confirmLogout.title")}</DialogTitle>
            <DialogDescription>{t("userMenu.confirmLogout.description")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {t("userMenu.confirmLogout.stay")}
              </Button>
            </DialogClose>
            <Button type="button" variant="destructive" onClick={() => void logout()}>
              {t("userMenu.confirmLogout.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={failure !== null} onOpenChange={(open) => !open && setFailure(null)}>
        <DialogContent onCloseAutoFocus={focusTrigger}>
          <DialogHeader>
            <DialogTitle>{t("userMenu.logoutFailed.title")}</DialogTitle>
            <DialogDescription asChild>
              <p role="alert" className="text-destructive">
                {failure && errorText(t, failure.error, failure.held ? "sets.held" : undefined)}
                {failure?.held && ` ${t("userMenu.logoutFailed.held")}`}
                {failure?.cancelled && ` ${t("userMenu.logoutFailed.cancelled")}`}
              </p>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {t("userMenu.logoutFailed.close")}
              </Button>
            </DialogClose>
            <Button type="button" onClick={() => void logout()}>
              {t("userMenu.logoutFailed.retry")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The longest that discarding uploads before sign-out may take. */
const DISCARD_TIMEOUT_MS = 5000;

/** Waits for `promise`, but at most `ms`; the outcome does not matter. */
async function settleWithin(promise: Promise<unknown>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  try {
    await Promise.race([promise.catch(() => {}), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

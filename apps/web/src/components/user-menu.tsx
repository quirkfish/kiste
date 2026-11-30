import { unwrap } from "@kiste/api";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouteContext } from "@tanstack/react-router";
import { KeyRoundIcon, LogOutIcon, SettingsIcon, UserRoundIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { client, meQuery } from "@/api";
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
import { errorText } from "@/lib/errors";
import { createResumeStore } from "@/lib/resume-store";

/**
 * Menü der angemeldeten Person am Fuß der Seitenleiste (ADR 0029, Abschnitt 1): die Verwaltung (nur für globale Admins;
 * ein Eintrag, Benutzer, Agenten und Audit-Log sind dort Reiter), Tokens, Konto (mit Passwort) und Abmelden, mit
 * Rückfrage, solange Uploads laufen. Auf dem Handy steht es am Fuß der Schublade.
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
   * Das Abmelden ist gescheitert: warum, ob dabei schon Uploads abgebrochen wurden und ob es eine zurückgehaltene Aktion an
   * einem Set war, die nicht ankam (dann ist man noch angemeldet).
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
    // Erst alle Uploads abbrechen und ihren Stand auf dem Server verwerfen, solange die Sitzung noch gilt (danach antwortete
    // der Server mit 401, und der Upload bliebe liegen); höchstens 5 Sekunden, ein Fehler dabei hält das Abmelden nicht auf.
    const cancelled =
      Boolean(failure?.cancelled) || queue.getSnapshot().some((upload) => upload.status !== "done");
    await settleWithin(queue.cancelAll(), DISCARD_TIMEOUT_MS);
    // Zurückgehaltene Aktionen an Kandidaten-Sets gehen vorher raus, solange die Sitzung noch gilt (ADR 0020), und was
    // schon unterwegs ist, kommt erst an; höchstens 5 Sekunden. Scheitert dabei eine, bleibt man angemeldet: Nach dem
    // Abmelden könnte sie niemand mehr wiederholen. Ihr Hinweis steht oben; ein zweites Abmelden vergisst sie.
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
    // 401: Die Sitzung war schon beendet, auch das ist abgemeldet.
    try {
      const result = await client.api.POST("/auth/logout");
      if (result.response.status !== 401) unwrap(result);
    } catch (error) {
      // Man bleibt angemeldet; die Uploads sind dann schon abgebrochen, und die Meldung sagt es.
      setFailure({ error: error instanceof Error ? error : new Error(String(error)), cancelled });
      return;
    }
    createResumeStore({ userId: me.id }).clear();
    heldActions.clear();
    queryClient.clear();
    queryClient.setQueryData(meQuery.queryKey, null);
    await navigate({ to: "/login", search: {} });
  }

  /** Nach einem Dialog kehrt der Fokus zum Menü zurück: Dessen Eintrag gibt es beim Schließen nicht mehr. */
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
            {/* Menschen sind Kreise, Agenten abgerundete Quadrate: Die Form trägt die Unterscheidung. */}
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
          {/* Die Verwaltung nur für globale Admins; die Route und der Server sperren sie auch (ADR 0008). */}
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
          {/* Mit laufenden Uploads erst nach Rückfrage: Abmelden würde sie abbrechen. */}
          <DropdownMenuItem onSelect={() => (uploading ? setConfirming(true) : void logout())}>
            <LogOutIcon aria-hidden />
            {t("userMenu.logout")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent
          // Das Menü ist beim Öffnen schon zu, seinen Eintrag gibt es nicht mehr: Der Fokus kehrt sonst nicht zurück.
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

/** So lange darf das Verwerfen der Uploads vor dem Abmelden höchstens dauern. */
const DISCARD_TIMEOUT_MS = 5000;

/** Wartet auf `promise`, aber höchstens `ms`; wie es ausgeht, zählt nicht. */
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

import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouteContext } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { client, meQuery } from "@/api";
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

/**
 * Menü der angemeldeten Person am Fuß der Seitenleiste: Passwort, Tokens, Verwaltung (nur für Admins) und Abmelden, mit
 * Rückfrage, solange Uploads laufen.
 */
export function UserMenu() {
  const { t } = useTranslation();
  const { me } = useRouteContext({ from: "/_app" });
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const queue = useUploadQueue();
  const uploading = useUploadsActive();
  const [confirming, setConfirming] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

  async function logout() {
    setConfirming(false);
    // 401: Die Sitzung war schon beendet, auch das ist abgemeldet. Scheitert es sonst (Server nicht erreichbar), bleibt man
    // angemeldet, und die Uploads laufen weiter oder warten mit ihrer Meldung auf „Erneut versuchen“.
    const done = await client.api.POST("/auth/logout").then(
      ({ response }) => response.ok || response.status === 401,
      () => false,
    );
    if (!done) return;
    // Abmelden bricht laufende Uploads ab; sie sollen nicht mehr senden, wenn die Sitzung endet.
    queue.cancelAll();
    queryClient.clear();
    queryClient.setQueryData(meQuery.queryKey, null);
    await navigate({ to: "/login", search: {} });
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            ref={trigger}
            variant="ghost"
            aria-label={t("userMenu.label")}
            className="h-auto min-h-11 min-w-0 shrink flex-1 justify-start gap-2.5 px-1.5 py-1 md:min-h-10"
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
        <DropdownMenuContent side="top" align="start" className="w-56">
          <DropdownMenuLabel>{me.name}</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <Link to="/password">{t("userMenu.changePassword")}</Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link to="/tokens">{t("userMenu.tokens")}</Link>
          </DropdownMenuItem>
          {/* Der Admin-Bereich nur für Admins; die Route und der Server sperren ihn auch (ADR 0008). */}
          {me.isAdmin && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>{t("userMenu.admin")}</DropdownMenuLabel>
              <DropdownMenuItem asChild>
                <Link to="/admin/agents">{t("userMenu.agents")}</Link>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          {/* Mit laufenden Uploads erst nach Rückfrage: Abmelden würde sie abbrechen. */}
          <DropdownMenuItem onSelect={() => (uploading ? setConfirming(true) : void logout())}>
            {t("userMenu.logout")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent
          // Das Menü ist beim Öffnen schon zu, seinen Eintrag gibt es nicht mehr: Der Fokus kehrt sonst nicht zurück.
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus();
          }}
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
    </>
  );
}

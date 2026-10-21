import { unwrap } from "@kiste/api";
import { useMutation } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { client } from "@/api";
import { AuthPage } from "@/components/form";
import { LinkForm } from "@/components/invite/link-form";
import { InvalidLink } from "@/components/invite/link-states";
import { ErrorState, LoadingState } from "@/components/states";
import { isNotFound } from "@/lib/errors";
import { takeInviteToken } from "@/lib/invite";
import { NEVER_PAUSE } from "@/lib/mutation-mode";

/**
 * Konto-Link annehmen (F-71, ADR 0017): Einladung oder Passwort-Reset, ohne App-Rahmen und ohne Anmeldung. Der Link
 * lautet `/einladung#t=<token>`. Vor dem Rendern liest die Route das Token aus dem Fragment in den Speicher
 * (`takeInviteToken`) und ersetzt die Adresse durch dieselbe ohne Fragment, über den Router: So kennt auch sein Zustand
 * das Fragment nicht mehr, und kein Eintrag der Browser-Historie trägt das Token.
 */
export const Route = createFileRoute("/einladung")({
  beforeLoad: ({ location }) => {
    if (!location.hash) return;
    takeInviteToken(location.hash);
    throw redirect({ to: "/einladung", search: true, replace: true });
  },
  component: InvitePage,
});

function InvitePage() {
  const { t } = useTranslation();
  // Nur im Zustand der Komponente; nie in einer Adresse, im Query-Cache oder im Browser-Speicher.
  const [token] = useState(() => takeInviteToken());
  const lookup = useMutation({
    ...NEVER_PAUSE,
    mutationFn: async (value: string) =>
      unwrap(await client.api.POST("/account-links/lookup", { body: { token: value } })),
  });
  const { mutate } = lookup;
  // Einmal nachschlagen, auch wenn `StrictMode` den Effekt doppelt ausführt.
  const started = useRef(false);
  useEffect(() => {
    if (!token || started.current) return;
    started.current = true;
    mutate(token);
  }, [token, mutate]);

  if (!token || (lookup.error && isNotFound(lookup.error))) return <InvalidLink />;
  if (lookup.error) {
    return (
      <AuthPage title={t("invite.loading")}>
        <ErrorState error={lookup.error} onRetry={() => mutate(token)} />
      </AuthPage>
    );
  }
  if (!lookup.data) {
    return (
      <AuthPage title={t("invite.loading")}>
        <LoadingState rows={2} rowClassName="h-10" />
      </AuthPage>
    );
  }
  return <LinkForm token={token} link={lookup.data} />;
}

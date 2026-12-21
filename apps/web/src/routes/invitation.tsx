import { unwrap } from "@quirkfish/kiste-api";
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
 * Accepting an account link (F-71, ADR 0017): invitation or password reset, without the app frame and without sign-in.
 * The link reads `/invitation#t=<token>`. Before rendering, the route reads the token from the fragment into memory
 * (`takeInviteToken`) and replaces the URL with the same one without the fragment, via the router: that way its state no
 * longer knows the fragment either, and no browser history entry carries the token.
 */
export const Route = createFileRoute("/invitation")({
  beforeLoad: ({ location }) => {
    if (!location.hash) return;
    takeInviteToken(location.hash);
    throw redirect({ to: "/invitation", search: true, replace: true });
  },
  component: InvitePage,
});

function InvitePage() {
  const { t } = useTranslation();
  // Only in the component's state; never in a URL, the query cache or browser storage.
  const [token] = useState(() => takeInviteToken());
  const lookup = useMutation({
    ...NEVER_PAUSE,
    mutationFn: async (value: string) =>
      unwrap(await client.api.POST("/account-links/lookup", { body: { token: value } })),
  });
  const { mutate } = lookup;
  // Look it up once, even if `StrictMode` runs the effect twice.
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

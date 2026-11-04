import { type AccountLinkLookup, unwrap } from "@kiste/api";
import {
  HANDLE_MAX_LENGTH,
  HANDLE_PATTERN,
  NAME_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from "@kiste/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { client, meQuery } from "@/api";
import { AuthPage, Field, FormError, field } from "@/components/form";
import { heldActions } from "@/components/sets/held";
import { Button } from "@/components/ui/button";
import { suggestHandle } from "@/lib/agents";
import { isNotFound } from "@/lib/errors";
import { forgetInviteToken } from "@/lib/invite";
import { NEVER_PAUSE } from "@/lib/mutation-mode";
import { InvalidLink, SignedInNotice } from "./link-states";

/**
 * Das Formular zu einem gültigen Link: bei einer Einladung Name, Handle und Passwort, beim Reset nur das Passwort. Das
 * Einlösen meldet an (der Server setzt das Session-Cookie und beendet eine vorhandene Session dieses Browsers); danach
 * geht es in den Eingang. Ein vergebener oder reservierter Handle bleibt am Formular, der Link bleibt gültig; ist er
 * inzwischen ungültig (404), erscheint der Fehlerzustand.
 */
export function LinkForm({ token, link }: { token: string; link: AccountLinkLookup }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const me = useQuery(meQuery).data;
  const invite = link.kind === "invite";
  const [name, setName] = useState(invite ? (link.suggestedName ?? "") : "");
  // Der Handle folgt dem Namen, bis er von Hand geändert wird (wie beim Anlegen eines Agenten).
  const [handleEdit, setHandleEdit] = useState<string>();
  const handle = handleEdit ?? suggestHandle(name);

  const redeem = useMutation({
    // Geheimnistragend (Einladungs- und Reset-Link): offline sofort scheitern statt später unbemerkt einlösen.
    ...NEVER_PAUSE,
    mutationFn: async (form: FormData) => {
      const password = field(form, "password");
      if (password !== field(form, "passwordRepeat")) throw new Error("password_mismatch");
      const body = invite
        ? { token, handle: handle.trim(), name: name.trim(), password }
        : { token, password };
      return unwrap(await client.api.POST("/account-links/redeem", { body }));
    },
    onSuccess: async (user) => {
      // Der Link ist verbraucht; nichts aus dem Cache gehört dem neuen Konto (wie bei Login und Einrichtung), auch keine
      // zurückgehaltene Aktion an einem Set.
      forgetInviteToken();
      heldActions.claim(user.id);
      queryClient.clear();
      queryClient.setQueryData(meQuery.queryKey, user);
      await navigate({ to: "/", replace: true });
    },
  });

  if (redeem.error && isNotFound(redeem.error)) return <InvalidLink />;

  const intro = invite
    ? link.invitedBy
      ? t("invite.invite.introBy", { name: link.invitedBy.name, handle: link.invitedBy.handle })
      : t("invite.invite.intro")
    : t("invite.reset.intro", { name: link.account.name, handle: link.account.handle });

  return (
    <AuthPage title={t(invite ? "invite.invite.title" : "invite.reset.title")}>
      <p className="mb-4 text-muted-foreground text-sm">{intro}</p>
      {me && <SignedInNotice me={me} />}
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          redeem.mutate(new FormData(e.currentTarget));
        }}
      >
        {invite && (
          <>
            <Field
              label={t("auth.name")}
              name="name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              autoComplete="name"
              maxLength={NAME_MAX_LENGTH}
              required
            />
            <Field
              label={t("auth.handle")}
              hint={t("invite.handleHint")}
              title={t("invite.handleHint")}
              name="handle"
              value={handle}
              onChange={(event) => setHandleEdit(event.target.value)}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              pattern={HANDLE_PATTERN.source}
              maxLength={HANDLE_MAX_LENGTH}
              required
            />
          </>
        )}
        <Field
          label={t(invite ? "auth.password" : "invite.reset.password")}
          hint={t("auth.passwordHint", { min: PASSWORD_MIN_LENGTH })}
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={PASSWORD_MIN_LENGTH}
          required
        />
        <Field
          label={t("auth.passwordRepeat")}
          name="passwordRepeat"
          type="password"
          autoComplete="new-password"
          required
        />
        <FormError error={redeem.error} scope="invite" />
        <Button type="submit" disabled={redeem.isPending}>
          {t(invite ? "invite.invite.submit" : "invite.reset.submit")}
        </Button>
      </form>
    </AuthPage>
  );
}

import {
  HANDLE_MAX_LENGTH,
  HANDLE_PATTERN,
  NAME_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from "@kiste/core";
import { type AccountLinkLookup, unwrap } from "@quirkfish/kiste-api";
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
 * The form for a valid link: for an invitation name, handle and password, for a reset only the password. Redeeming
 * signs in (the server sets the session cookie and ends any existing session of this browser); then it goes to Start.
 * A taken or reserved handle keeps the person on the form and the link stays valid; if the link has become invalid
 * meanwhile (404), the error state appears.
 */
export function LinkForm({ token, link }: { token: string; link: AccountLinkLookup }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const me = useQuery(meQuery).data;
  const invite = link.kind === "invite";
  const [name, setName] = useState(invite ? (link.suggestedName ?? "") : "");
  // The handle follows the name until edited by hand (as when creating an agent).
  const [handleEdit, setHandleEdit] = useState<string>();
  const handle = handleEdit ?? suggestHandle(name);

  const redeem = useMutation({
    // Carries a secret (invitation and reset link): fail immediately when offline instead of redeeming unnoticed later.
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
      // The link is used up; nothing in the cache belongs to the new account (as with sign-in and setup), not even a
      // held action on a set.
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

import { NAME_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@kiste/core";
import { KisteApiError, unwrap } from "@quirkfish/kiste-api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { client, meQuery } from "@/api";
import { AuthPage, Field, FormError, field } from "@/components/form";
import { Button } from "@/components/ui/button";
import { UsernameField, useUsername } from "@/components/username-field";
import { cleanSetupCode, rememberSetupCode, useSetupLink } from "@/lib/setup-code";

/** Shows the setup code again (docs/operations.md). */
const SETUP_COMMAND = "docker compose exec kiste node src/setup.ts";

/**
 * The initial setup (ADR 0038). The link printed by `node src/setup.ts --url …` carries the setup code in the fragment;
 * as with `/invitation` it leaves the address, and with it the browser history, before the page renders.
 */
export const Route = createFileRoute("/setup")({
  beforeLoad: async ({ location }) => {
    if (location.hash) {
      rememberSetupCode(location.hash);
      throw redirect({ to: "/setup", replace: true });
    }
    const { required } = unwrap(await client.api.GET("/setup"));
    if (!required) {
      rememberSetupCode("");
      // Not to the login: whoever opens the link again later is often still signed in.
      throw redirect({ to: "/" });
    }
  },
  component: SetupPage,
});

function SetupPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [handle, setHandle] = useUsername(name);
  const link = useSetupLink();
  const [usedLink, setUsedLink] = useState(link);
  const [code, setCode] = useState(link.code);
  // With a link there is nothing to type; if its code turns out wrong, the field appears with the error.
  const [askForCode, setAskForCode] = useState(!code);
  if (link !== usedLink) {
    setUsedLink(link);
    if (link.code) {
      setCode(link.code);
      setAskForCode(false);
    }
  }
  const setup = useMutation({
    mutationFn: async ({ form }: { form: FormData; link: object }) => {
      if (field(form, "password") !== field(form, "passwordRepeat")) {
        throw new Error("password_mismatch");
      }
      return unwrap(
        await client.api.POST("/setup", {
          headers: { Authorization: `Bearer ${cleanSetupCode(code)}` },
          body: {
            name: name.trim(),
            handle,
            password: field(form, "password"),
          },
        }),
      );
    },
    onError: (error) => {
      if (error instanceof KisteApiError && error.status === 401) setAskForCode(true);
    },
    onSuccess: async (me) => {
      rememberSetupCode("");
      // As with login: nothing from an earlier state of the cache belongs to the new user.
      queryClient.clear();
      queryClient.setQueryData(meQuery.queryKey, me);
      await navigate({ to: "/" });
    },
  });
  // A link opened since then brings another code: the error of the last attempt no longer applies.
  const error = setup.variables?.link === link ? setup.error : null;
  const wrongCode = error instanceof KisteApiError && error.status === 401;
  const codeInput = useRef<HTMLInputElement>(null);
  // The message stands at the code, the first field, and the page scrolls there: on a phone the button is far below.
  useEffect(() => {
    if (wrongCode && setup.submittedAt) codeInput.current?.focus();
  }, [wrongCode, setup.submittedAt]);

  return (
    <AuthPage title={t("setup.title")}>
      <p className="mb-4 text-muted-foreground text-sm">{t("setup.intro")}</p>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          setup.mutate({ form: new FormData(e.currentTarget), link });
        }}
      >
        {askForCode && (
          <div className="grid gap-1.5">
            <Field
              ref={codeInput}
              label={t("setup.code")}
              hint={t("setup.codeHint", { command: SETUP_COMMAND })}
              value={code}
              onChange={(event) => setCode(event.target.value)}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              required
            />
            {wrongCode && <FormError error={error} scope="setup" />}
          </div>
        )}
        <Field
          label={t("auth.name")}
          name="name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          autoComplete="name"
          maxLength={NAME_MAX_LENGTH}
          required
        />
        <UsernameField
          hint={t("auth.handleHint")}
          value={handle}
          onChange={setHandle}
          autoComplete="username"
        />
        <Field
          label={t("auth.password")}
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
        {!wrongCode && <FormError error={error} scope="setup" />}
        <Button type="submit" disabled={setup.isPending}>
          {t("setup.submit")}
        </Button>
      </form>
    </AuthPage>
  );
}

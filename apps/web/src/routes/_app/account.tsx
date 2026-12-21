import { NAME_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@kiste/core";
import { unwrap } from "@quirkfish/kiste-api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { client, meQuery } from "@/api";
import { Field, FormError, field } from "@/components/form";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/_app/account")({ component: AccountPage });

/** One's own account (F-71): name and password. The handle is fixed; another admin grants admin rights. */
function AccountPage() {
  const { t } = useTranslation();
  return (
    <div className="grid max-w-sm gap-8">
      <h1 className="font-semibold text-2xl">{t("account.title")}</h1>
      <NameSection />
      <PasswordSection />
    </div>
  );
}

/**
 * One's own name (`PATCH /auth/me`). Afterwards the new user is in `meQuery`, and the router re-reads it into its context
 * (user menu); all other queries refetch so author names in lists, comments and history follow.
 */
function NameSection() {
  const { t } = useTranslation();
  const { me } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const router = useRouter();
  const rename = useMutation({
    mutationFn: async (name: string) =>
      unwrap(await client.api.PATCH("/auth/me", { body: { name } })),
    onSuccess: async (user) => {
      queryClient.setQueryData(meQuery.queryKey, user);
      await router.invalidate();
      await queryClient.invalidateQueries({
        predicate: (query) => query.queryKey[0] !== meQuery.queryKey[0],
      });
    },
  });

  return (
    <section className="grid gap-4">
      <h2 className="font-semibold text-lg">{t("account.name.title")}</h2>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          rename.mutate(field(new FormData(e.currentTarget), "name").trim());
        }}
      >
        <Field
          label={t("account.name.label")}
          hint={t("account.name.hint", { handle: me.handle })}
          name="name"
          defaultValue={me.name}
          autoComplete="name"
          maxLength={NAME_MAX_LENGTH}
          required
        />
        <FormError error={rename.error} scope="account" />
        {rename.isSuccess && (
          <p role="status" className="text-sm">
            {t("account.name.saved")}
          </p>
        )}
        <Button type="submit" disabled={rename.isPending}>
          {t("account.name.submit")}
        </Button>
      </form>
    </section>
  );
}

/** Changes one's own password (`POST /auth/password`); all other sessions end. */
function PasswordSection() {
  const { t } = useTranslation();
  const change = useMutation({
    mutationFn: async (form: FormData) => {
      if (field(form, "newPassword") !== field(form, "passwordRepeat")) {
        throw new Error("password_mismatch");
      }
      unwrap(
        await client.api.POST("/auth/password", {
          body: {
            currentPassword: field(form, "currentPassword"),
            newPassword: field(form, "newPassword"),
          },
        }),
      );
    },
  });

  return (
    <section className="grid gap-4">
      <h2 className="font-semibold text-lg">{t("password.title")}</h2>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          change.mutate(new FormData(form), { onSuccess: () => form.reset() });
        }}
      >
        <Field
          label={t("password.current")}
          name="currentPassword"
          type="password"
          autoComplete="current-password"
          required
        />
        <Field
          label={t("password.new")}
          hint={t("auth.passwordHint", { min: PASSWORD_MIN_LENGTH })}
          name="newPassword"
          type="password"
          autoComplete="new-password"
          minLength={PASSWORD_MIN_LENGTH}
          required
        />
        <Field
          label={t("password.repeat")}
          name="passwordRepeat"
          type="password"
          autoComplete="new-password"
          required
        />
        <FormError error={change.error} />
        {change.isSuccess && (
          <p role="status" className="text-sm">
            {t("password.changed")}
          </p>
        )}
        <Button type="submit" disabled={change.isPending}>
          {t("password.submit")}
        </Button>
      </form>
    </section>
  );
}

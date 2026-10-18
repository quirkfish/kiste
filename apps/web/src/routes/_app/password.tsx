import { unwrap } from "@kiste/api";
import { PASSWORD_MIN_LENGTH } from "@kiste/core";
import { useMutation } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { client } from "@/api";
import { Field, FormError, field } from "@/components/form";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/_app/password")({ component: PasswordPage });

function PasswordPage() {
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
    <div className="max-w-sm">
      <h1 className="mb-4 font-semibold text-2xl">{t("password.title")}</h1>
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
    </div>
  );
}

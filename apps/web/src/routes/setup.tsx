import { NAME_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@kiste/core";
import { unwrap } from "@quirkfish/kiste-api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { client, meQuery } from "@/api";
import { AuthPage, Field, FormError, field } from "@/components/form";
import { Button } from "@/components/ui/button";
import { UsernameField, useUsername } from "@/components/username-field";

export const Route = createFileRoute("/setup")({
  beforeLoad: async () => {
    const { required } = unwrap(await client.api.GET("/setup"));
    if (!required) throw redirect({ to: "/login" });
  },
  component: SetupPage,
});

function SetupPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [handle, setHandle] = useUsername(name);
  const setup = useMutation({
    mutationFn: async (form: FormData) => {
      if (field(form, "password") !== field(form, "passwordRepeat")) {
        throw new Error("password_mismatch");
      }
      return unwrap(
        await client.api.POST("/setup", {
          headers: { Authorization: `Bearer ${field(form, "adminToken")}` },
          body: {
            name: name.trim(),
            handle,
            password: field(form, "password"),
          },
        }),
      );
    },
    onSuccess: async (me) => {
      // As with login: nothing from an earlier state of the cache belongs to the new user.
      queryClient.clear();
      queryClient.setQueryData(meQuery.queryKey, me);
      await navigate({ to: "/" });
    },
  });

  return (
    <AuthPage title={t("setup.title")}>
      <p className="mb-4 text-muted-foreground text-sm">{t("setup.intro")}</p>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          setup.mutate(new FormData(e.currentTarget));
        }}
      >
        <Field
          label={t("setup.adminToken")}
          hint={t("setup.adminTokenHint")}
          name="adminToken"
          type="password"
          autoComplete="off"
          required
        />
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
        <FormError error={setup.error} scope="setup" />
        <Button type="submit" disabled={setup.isPending}>
          {t("setup.submit")}
        </Button>
      </form>
    </AuthPage>
  );
}

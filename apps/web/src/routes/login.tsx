import { unwrap } from "@quirkfish/kiste-api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { client, meQuery, safeRedirect } from "@/api";
import { AuthPage, Field, FormError, field } from "@/components/form";
import { heldActions } from "@/components/sets/held";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/login")({
  validateSearch: (search: Record<string, unknown>): { redirect?: string } =>
    typeof search.redirect === "string" ? { redirect: search.redirect } : {},
  component: LoginPage,
});

function LoginPage() {
  const { t } = useTranslation();
  const { redirect } = Route.useSearch();
  const router = useRouter();
  const queryClient = useQueryClient();
  const login = useMutation({
    mutationFn: async (form: FormData) =>
      unwrap(
        await client.api.POST("/auth/login", {
          // Usernames are shown as "@robin" everywhere, so people type them that way too.
          body: {
            handle: field(form, "handle").trim().replace(/^@/, ""),
            password: field(form, "password"),
          },
        }),
      ),
    onSuccess: (me) => {
      // If the previous user's session expired, their data is still in the cache; the new user must not see it. Likewise
      // their held actions on sets: they would otherwise go out in the new session (ADR 0020).
      heldActions.claim(me.id);
      queryClient.clear();
      queryClient.setQueryData(meQuery.queryKey, me);
      router.history.push(safeRedirect(redirect));
    },
  });

  return (
    <AuthPage title={t("login.title")}>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          login.mutate(new FormData(e.currentTarget));
        }}
      >
        <Field
          label={t("auth.handle")}
          name="handle"
          autoComplete="username"
          autoCapitalize="none"
          required
        />
        <Field
          label={t("auth.password")}
          name="password"
          type="password"
          autoComplete="current-password"
          required
        />
        <FormError error={login.error} />
        <Button type="submit" disabled={login.isPending}>
          {t("login.submit")}
        </Button>
      </form>
    </AuthPage>
  );
}

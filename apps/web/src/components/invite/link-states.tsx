import type { User } from "@quirkfish/kiste-api";
import { useTranslation } from "react-i18next";
import { AuthPage } from "@/components/form";

/**
 * The link is not usable (missing, unknown, used, expired, revoked): one text for all cases, like the server
 * (one 404 `link_invalid`), and no form.
 */
export function InvalidLink() {
  const { t } = useTranslation();
  return (
    <AuthPage title={t("invite.invalid.title")}>
      <p role="alert" className="text-muted-foreground text-sm">
        {t("errors.link_invalid")}
      </p>
    </AuthPage>
  );
}

/** Someone is already signed in in this browser: who, and that redeeming switches the account. */
export function SignedInNotice({ me }: { me: User }) {
  const { t } = useTranslation();
  return (
    <p className="mb-4 rounded-lg border bg-secondary p-3 text-sm">
      {t("invite.signedIn", { name: me.name, handle: me.handle })}
    </p>
  );
}

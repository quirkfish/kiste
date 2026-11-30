import type { User } from "@kiste/api";
import { useTranslation } from "react-i18next";
import { AuthPage } from "@/components/form";

/**
 * Der Link taugt nicht (fehlt, unbekannt, benutzt, abgelaufen, widerrufen): ein Text für alle Fälle, wie der Server
 * (eine 404 `link_invalid`), und kein Formular.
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

/** In diesem Browser ist schon jemand angemeldet: Wer, und dass das Einlösen das Konto wechselt. */
export function SignedInNotice({ me }: { me: User }) {
  const { t } = useTranslation();
  return (
    <p className="mb-4 rounded-lg border bg-secondary p-3 text-sm">
      {t("invite.signedIn", { name: me.name, handle: me.handle })}
    </p>
  );
}

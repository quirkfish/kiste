import { createFileRoute, redirect } from "@tanstack/react-router";

/** Die frühere Seite „Passwort ändern“: Name und Passwort stehen jetzt auf der Konto-Seite. Alte Lesezeichen führen dorthin. */
export const Route = createFileRoute("/_app/password")({
  beforeLoad: () => {
    throw redirect({ to: "/account", replace: true });
  },
});

import { createFileRoute, redirect } from "@tanstack/react-router";
import { LIBRARY } from "@/lib/nav";

/**
 * Die Startseite ist bis M4.5-03 die Bibliothek; dann der Eingang. Projektliste und -verwaltung liegen unter
 * `/projekte`.
 */
export const Route = createFileRoute("/_app/")({
  beforeLoad: () => {
    throw redirect({ to: LIBRARY });
  },
});

import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * Die frühere Projektliste (ADR 0029, Abschnitt 1): Die Projekte stehen jetzt auf dem Start, Bearbeiten und Archivieren in
 * den Einstellungen des Projekts, Wiederherstellen unter „Archiviert“ auf dem Start. Alte Links und Lesezeichen führen dorthin.
 */
export const Route = createFileRoute("/_app/projekte")({
  beforeLoad: () => {
    throw redirect({ to: "/", replace: true });
  },
});

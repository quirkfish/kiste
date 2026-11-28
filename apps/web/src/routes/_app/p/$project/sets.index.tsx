import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * Die Liste der Kandidaten-Sets eines Projekts gibt es nicht mehr (ADR 0025): Die Projektseite zeigt die Besetzung.
 * Alte Links (`…/sets`) führen dorthin; die Seite eines einzelnen Sets bleibt.
 */
export const Route = createFileRoute("/_app/p/$project/sets/")({
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/p/$project",
      params: { project: params.project },
      replace: true,
    });
  },
});

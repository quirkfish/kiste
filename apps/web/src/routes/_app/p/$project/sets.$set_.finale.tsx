import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * Das Finale gibt es nicht mehr (ADR 0020): Alte Links (`…/sets/$set/finale?c=3,11`) führen auf die Seite des Sets, wo
 * man aus allen Kandidaten wählt.
 */
export const Route = createFileRoute("/_app/p/$project/sets/$set_/finale")({
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/p/$project/sets/$set",
      params: { project: params.project, set: params.set },
      search: { c: undefined, size: undefined },
      replace: true,
    });
  },
});

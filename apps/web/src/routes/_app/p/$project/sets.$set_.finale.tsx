import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * The finale no longer exists (ADR 0020): old links (`…/sets/$set/finale?c=3,11`) lead to the set's page, where one
 * picks from all candidates.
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

import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * A project's list of candidate sets no longer exists (ADR 0025): the project page shows the cast. Old links (`…/sets`)
 * lead there; the page of a single set stays.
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

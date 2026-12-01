import { createFileRoute, redirect } from "@tanstack/react-router";
import { StartPage } from "@/components/start/start-page";
import { legacyStartTarget } from "@/lib/start";

/**
 * The start page (ADR 0029, section 2): project wall, "Questions for you" and "With agents". It replaces the inbox; its
 * old URLs redirect (`?entry=<project>/<asset>` to the asset, `?side=` and the filters to `/`).
 */
export const Route = createFileRoute("/_app/")({
  beforeLoad: ({ location }) => {
    const target = legacyStartTarget(location.search as Record<string, unknown>);
    if (target) throw redirect({ ...target, replace: true });
  },
  component: StartPage,
});

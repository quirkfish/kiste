import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * The former project list (ADR 0029, section 1): projects now live on the start page, editing and archiving in the
 * project's settings, restoring under "Archived" on the start page. Old links and bookmarks lead there.
 */
export const Route = createFileRoute("/_app/projekte")({
  beforeLoad: () => {
    throw redirect({ to: "/", replace: true });
  },
});

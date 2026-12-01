import { createFileRoute, redirect } from "@tanstack/react-router";

/** The former "Change password" page: name and password now live on the account page. Old bookmarks lead there. */
export const Route = createFileRoute("/_app/password")({
  beforeLoad: () => {
    throw redirect({ to: "/account", replace: true });
  },
});

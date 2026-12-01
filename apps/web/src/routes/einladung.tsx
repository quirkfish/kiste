import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * The former German URL of account links: links issued before the rename still read `/einladung#t=<token>`. The fragment
 * goes along; `/invitation` then takes the token and drops it from the URL. `replace` keeps it out of the history.
 */
export const Route = createFileRoute("/einladung")({
  beforeLoad: ({ location }) => {
    throw redirect({ to: "/invitation", hash: location.hash, replace: true });
  },
});

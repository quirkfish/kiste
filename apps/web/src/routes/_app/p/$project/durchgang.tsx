import { createFileRoute, redirect } from "@tanstack/react-router";
import { parsePassSearch } from "@/lib/pass";

/** The pass's former German URL: redirects with position and filter (links, bookmarks). */
export const Route = createFileRoute("/_app/p/$project/durchgang")({
  validateSearch: parsePassSearch,
  beforeLoad: ({ params, search }) => {
    throw redirect({ to: "/p/$project/pass", params, search, replace: true });
  },
});

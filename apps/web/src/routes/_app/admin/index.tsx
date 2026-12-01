import { createFileRoute, redirect } from "@tanstack/react-router";

/** `/admin` leads to the first tab, the users; the area's gate (`admin.tsx`) checks first. */
export const Route = createFileRoute("/_app/admin/")({
  beforeLoad: () => {
    throw redirect({ to: "/admin/users", replace: true });
  },
});

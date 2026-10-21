import { createFileRoute, redirect } from "@tanstack/react-router";

/** `/admin` führt auf den ersten Reiter, die Benutzer; das Tor des Bereichs (`admin.tsx`) prüft vorher. */
export const Route = createFileRoute("/_app/admin/")({
  beforeLoad: () => {
    throw redirect({ to: "/admin/users", replace: true });
  },
});

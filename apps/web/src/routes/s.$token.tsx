import { createFileRoute } from "@tanstack/react-router";
import { GuestPage } from "@/components/guest/guest-page";

/**
 * Guest page of a guest link (F-76, ADR 0019): outside `_app`, so without sign-in, without `beforeLoad` and without the
 * app frame. The token comes from the path and is stored nowhere.
 */
export const Route = createFileRoute("/s/$token")({ component: GuestRoute });

function GuestRoute() {
  const { token } = Route.useParams();
  // Another link is another page: no state from the previous one.
  return <GuestPage key={token} token={token} />;
}

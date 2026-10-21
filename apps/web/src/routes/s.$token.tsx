import { createFileRoute } from "@tanstack/react-router";
import { GuestPage } from "@/components/guest/guest-page";

/**
 * Gastseite eines Gast-Links (F-76, ADR 0019): außerhalb von `_app`, also ohne Anmeldung, ohne `beforeLoad` und ohne
 * App-Rahmen. Das Token kommt aus dem Pfad und wird nirgends gespeichert.
 */
export const Route = createFileRoute("/s/$token")({ component: GuestRoute });

function GuestRoute() {
  const { token } = Route.useParams();
  // Ein anderer Link ist eine andere Seite: kein Zustand des vorigen.
  return <GuestPage key={token} token={token} />;
}

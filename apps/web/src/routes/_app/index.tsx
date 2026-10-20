import { createFileRoute } from "@tanstack/react-router";
import { InboxPage } from "@/components/inbox/inbox-page";
import { parseInboxSearch } from "@/lib/inbox";

/**
 * Die Startseite ist der Eingang (F-115, ADR 0012): was auf dich wartet und was bei Agenten liegt. Zustand (Liste,
 * Filter, gewählter Eintrag) steht in der Adresse: `?side=agents`, `?project=`, `?type=`, `?entry=`. Projektliste und
 * -verwaltung liegen unter `/projekte`.
 */
export const Route = createFileRoute("/_app/")({
  validateSearch: parseInboxSearch,
  // Liste und Detail füllen die Fläche und scrollen selbst.
  staticData: { bleed: true },
  component: Inbox,
});

function Inbox() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <InboxPage
      search={search}
      onSearchChange={(next, options) => void navigate({ search: next, replace: options?.replace })}
    />
  );
}

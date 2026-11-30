import { createFileRoute, redirect } from "@tanstack/react-router";
import { StartPage } from "@/components/start/start-page";
import { legacyStartTarget } from "@/lib/start";

/**
 * Der Start (ADR 0029, Abschnitt 2): Projektwand, „Fragen an dich“ und „Bei Claude“. Er ersetzt den Eingang; dessen alte
 * Adressen leiten weiter (`?entry=<projekt>/<asset>` auf das Asset, `?side=` und die Filter auf `/`).
 */
export const Route = createFileRoute("/_app/")({
  beforeLoad: ({ location }) => {
    const target = legacyStartTarget(location.search as Record<string, unknown>);
    if (target) throw redirect({ ...target, replace: true });
  },
  component: StartPage,
});

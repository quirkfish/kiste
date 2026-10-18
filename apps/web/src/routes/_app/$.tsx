import { createFileRoute } from "@tanstack/react-router";
import { NotFound } from "@/components/states";

/** Auffangroute für unbekannte Adressen: 404 im App-Rahmen, nach der Anmeldung. */
export const Route = createFileRoute("/_app/$")({ component: NotFound });

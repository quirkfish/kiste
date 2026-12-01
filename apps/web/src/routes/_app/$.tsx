import { createFileRoute } from "@tanstack/react-router";
import { NotFound } from "@/components/states";

/** Catch-all route for unknown URLs: 404 inside the app frame, after sign-in. */
export const Route = createFileRoute("/_app/$")({ component: NotFound });

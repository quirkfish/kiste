// Wer keinem Projekt zugeordnet ist (F-72, ADR 0016), sieht überall leere Listen. Dann gelten eigene Leerzustände statt
// „Alles erledigt“ oder „Lege das erste an“: Die Person kann weder etwas erledigen noch ein Projekt anlegen.
import { useQuery } from "@tanstack/react-query";
import { meQuery, projectsQuery } from "@/api";

/**
 * Wahr, wenn die Projektliste geladen und leer ist und die Person kein globaler Admin ist. Solange die Liste lädt oder
 * scheitert, `false`: Die Orte zeigen dann ihren Lade- oder Fehlerzustand. Globale Admins ohne Projekte behalten die
 * bisherigen Texte, denn sie können eines anlegen.
 */
export function useNoProjects(): boolean {
  const me = useQuery(meQuery);
  const projects = useQuery(projectsQuery);
  return !!me.data && !me.data.isAdmin && projects.data?.length === 0;
}

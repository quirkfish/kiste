import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { meQuery } from "@/api";
import { useRole } from "@/lib/can";
import { cn } from "@/lib/utils";

/**
 * Ruhiger Hinweis, was die angemeldete Person im Projekt (Slug oder ID) nur kann: ansehen (Betrachter) oder ansehen und
 * kommentieren (Kommentator). Bearbeiter, Projekt-Admins, globale Admins und der Ladezustand sehen nichts. Kein
 * `role="alert"`: Er erklärt fehlende Knöpfe, er meldet keinen Fehler.
 */
export function RoleNotice({ project, className }: { project: string; className?: string }) {
  const { t } = useTranslation();
  const me = useQuery(meQuery);
  const { role } = useRole(project);
  if (me.data?.isAdmin || (role !== "viewer" && role !== "commenter")) return null;
  return (
    <p className={cn("text-muted-foreground text-sm", className)}>{t(`roles.notice.${role}`)}</p>
  );
}

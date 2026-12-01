import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { meQuery } from "@/api";
import { useRole } from "@/lib/can";
import { cn } from "@/lib/utils";

/**
 * Quiet notice of what the signed-in person can only do in the project (slug or ID): view (viewer) or view and comment
 * (commenter). Editors, project admins, global admins and the loading state see nothing. No `role="alert"`: it explains
 * missing buttons, it does not report an error.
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

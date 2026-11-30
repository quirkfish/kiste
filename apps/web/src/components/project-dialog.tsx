import type { Project } from "@kiste/api";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { ProjectForm } from "@/components/project-form";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

/**
 * Dialog zum Anlegen (ohne `project`) oder Bearbeiten eines Projekts; `children` ist der Auslöser. Den Slug gibt es nur
 * beim Anlegen (ADR 0016); die Farbe vergibt beim Anlegen der Server, ändern lässt sie sich in den Einstellungen des
 * Projekts (ADR 0029). Beim Schließen verschwindet das Formular samt Eingaben und Fehlern,
 * beim Öffnen beginnt es neu.
 */
export function ProjectDialog({ project, children }: { project?: Project; children: ReactNode }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{project ? t("projects.editTitle") : t("projects.new")}</DialogTitle>
          <DialogDescription>
            {project
              ? t("projects.editDescription", { slug: project.slug })
              : t("projects.newDescription")}
          </DialogDescription>
        </DialogHeader>
        <ProjectForm
          project={project}
          onSaved={() => setOpen(false)}
          actions={(pending) => (
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  {t("common.cancel")}
                </Button>
              </DialogClose>
              <Button type="submit" disabled={pending}>
                {t("common.save")}
              </Button>
            </DialogFooter>
          )}
        />
      </DialogContent>
    </Dialog>
  );
}

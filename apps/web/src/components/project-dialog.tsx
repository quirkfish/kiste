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
 * Dialog zum Anlegen eines Projekts (globale Admins, ADR 0016) auf dem Start; `children` ist der Auslöser. Die Farbe
 * vergibt der Server; ändern lässt sie sich wie Name und Beschreibung in den Einstellungen des Projekts (ADR 0029). Beim
 * Schließen verschwindet das Formular samt Eingaben und Fehlern, beim Öffnen beginnt es neu.
 */
export function ProjectDialog({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("projects.new")}</DialogTitle>
          <DialogDescription>{t("projects.newDescription")}</DialogDescription>
        </DialogHeader>
        <ProjectForm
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

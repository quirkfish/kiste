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
 * Dialog for creating a project (global admins, ADR 0016) on Start; `children` is the trigger. The server assigns the
 * colour; like name and description it can be changed in the project settings (ADR 0029). Closing discards the form
 * with its inputs and errors; opening starts fresh.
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

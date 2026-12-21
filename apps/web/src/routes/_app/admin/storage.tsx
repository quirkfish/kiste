import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { StorageOverview } from "@/components/storage/storage-usage";

/** Storage per project and in total (ADR 0036), admins only: the admin area's gate (`admin.tsx`) shows everyone else the 404 page. */
export const Route = createFileRoute("/_app/admin/storage")({ component: StoragePage });

function StoragePage() {
  const { t } = useTranslation();
  return (
    <div className="max-w-3xl">
      <h1 className="mb-2 font-semibold text-2xl">{t("storage.title")}</h1>
      <p className="mb-4 text-muted-foreground text-sm">{t("storage.intro")}</p>
      <StorageOverview />
    </div>
  );
}

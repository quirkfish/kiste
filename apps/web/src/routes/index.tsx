import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

export const Route = createFileRoute("/")({ component: Home });

// ponytail: Hand-geschriebener Aufruf, bis der generierte API-Client da ist (#15).
async function fetchHealth(): Promise<{ status: string; version: string }> {
  const res = await fetch("/api/v1/health");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function Home() {
  const { t } = useTranslation();
  const health = useQuery({ queryKey: ["health"], queryFn: fetchHealth });

  return (
    <>
      <h1 className="font-semibold text-2xl">{t("home.title")}</h1>
      <p className="mt-2 text-muted-foreground">
        {health.isPending
          ? t("home.loading")
          : health.isError
            ? t("home.serverUnreachable")
            : t("home.serverVersion", { version: health.data.version })}
      </p>
    </>
  );
}

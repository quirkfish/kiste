import { unwrap } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { client } from "@/api";

export const Route = createFileRoute("/_app/")({ component: Home });

async function fetchHealth() {
  return unwrap(await client.api.GET("/health"));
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

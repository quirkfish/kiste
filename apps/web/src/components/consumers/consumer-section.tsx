import { type components, unwrap } from "@kiste/api";
import { USAGE_DEFAULT_CONSUMER } from "@kiste/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Gamepad2Icon } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ASSETS_KEY, client, consumersQuery } from "@/api";
import { CodeText } from "@/components/code-text";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { hardError } from "@/lib/errors";

type Consumer = components["schemas"]["UsageConsumerList"]["items"][number];

/**
 * Abschnitt „Verbraucher“ der Projekteinstellungen (ADR 0026, Nr. 6): die Repos, die für das Projekt melden, mit Name, Zahl
 * der Dateien im Spiel und seit wann; für Projekt-Admins (`mayManage`) „Abmelden“ mit Rückfrage. Ohne Verbraucher der
 * Hinweis auf `kiste init` und `kiste sync`. Die Liste sieht jeder im Projekt (ab Betrachter, wie der Server).
 */
export function ConsumerSection({ project, mayManage }: { project: string; mayManage: boolean }) {
  const { t } = useTranslation();
  const consumers = useQuery(consumersQuery(project));
  return (
    <section aria-labelledby="consumers-title">
      <h2 id="consumers-title" className="mb-2 font-semibold text-xl">
        {t("consumers.title")}
      </h2>
      <p className="mb-4 text-muted-foreground text-sm">{t("consumers.intro")}</p>
      {consumers.isPending ? (
        <LoadingState rows={1} />
      ) : hardError(consumers) ? (
        <ErrorState error={consumers.error} onRetry={() => consumers.refetch()} />
      ) : consumers.data.length === 0 ? (
        <div role="note" className="grid gap-1 rounded-lg border border-dashed p-3 text-sm">
          <p className="flex items-center gap-1.5 font-medium">
            <Gamepad2Icon className="size-4" aria-hidden />
            {t("consumers.empty")}
          </p>
          <p className="text-muted-foreground">
            <CodeText text={t("consumers.emptyHint")} />
          </p>
        </div>
      ) : (
        <ul className="grid gap-3" aria-label={t("consumers.list")}>
          {consumers.data.map((consumer) => (
            <ConsumerCard
              key={consumer.consumer}
              project={project}
              consumer={consumer}
              mayManage={mayManage}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Ein Verbraucher: Name, „3 Dateien im Spiel · seit 20.11.“ und für Projekt-Admins „Abmelden“ mit Rückfrage; bei `default`
 * der Hinweis, dass dort jede `kiste.json` ohne Namen meldet (#379).
 */
function ConsumerCard({
  project,
  consumer,
  mayManage,
}: {
  project: string;
  consumer: Consumer;
  mayManage: boolean;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const button = useRef<HTMLButtonElement>(null);
  const [asking, setAsking] = useState(false);
  const name = consumer.consumer;
  const signOff = useMutation({
    mutationFn: async () =>
      unwrap(
        await client.api.DELETE("/projects/{project}/consumers/{consumer}", {
          params: { path: { project, consumer: name } },
        }),
      ),
    // Die Zeilen dieses Verbrauchers sind geschlossen: Besetzung, Assets und die Liste der Verbraucher liegen unter `ASSETS_KEY`.
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ASSETS_KEY });
      setAsking(false);
    },
  });
  const since = new Intl.DateTimeFormat(i18n.language, {
    day: "numeric",
    month: "numeric",
    year: "numeric",
  }).format(new Date(consumer.since));
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border bg-card p-4 text-card-foreground">
      <div className="min-w-0 flex-1">
        <h3 className="break-all font-medium font-mono">{name}</h3>
        <p className="text-muted-foreground text-sm">
          {t("consumers.files", { count: consumer.files, date: since })}
        </p>
        {name === USAGE_DEFAULT_CONSUMER && (
          <p className="text-muted-foreground text-sm">
            <CodeText text={t("consumers.defaultHint")} />
          </p>
        )}
      </div>
      {mayManage && (
        <>
          <Button
            ref={button}
            variant="outline"
            size="sm"
            aria-label={t("consumers.signOffLabel", { name })}
            onClick={() => {
              signOff.reset();
              setAsking(true);
            }}
          >
            {t("consumers.signOff")}
          </Button>
          <ConfirmDialog
            open={asking}
            onOpenChange={setAsking}
            title={t("consumers.signOffDialog.title", { name })}
            description={t("consumers.signOffDialog.description", { name })}
            confirmLabel={t("consumers.signOff")}
            pending={signOff.isPending}
            error={signOff.error}
            errorScope="consumers"
            onConfirm={() => signOff.mutate()}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              button.current?.focus();
            }}
          />
        </>
      )}
    </li>
  );
}

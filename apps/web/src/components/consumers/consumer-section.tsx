import { USAGE_DEFAULT_CONSUMER } from "@kiste/core";
import { type components, unwrap } from "@quirkfish/kiste-api";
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
 * "Consumers" section of the project settings (ADR 0026, item 6): the repos reporting for the project, with name, number
 * of files in game and since when; for project admins (`mayManage`) "Unregister" with a confirmation. Without consumers,
 * a hint to `kiste init` and `kiste sync`. Everyone in the project sees the list (viewer and up, like the server).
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
 * One consumer: name, "3 files in game · since 11/20" and, for project admins, "Unregister" with a confirmation; for
 * `default` the hint that every `kiste.json` without a name reports there.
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
    // This consumer's rows are gone: cast, assets and the consumer list all live under `ASSETS_KEY`.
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

import type { Agent, ApiToken, TokenScope } from "@kiste/api";
import { unwrap } from "@kiste/api";
import { TOKEN_NAME_MAX_LENGTH, TOKEN_SCOPES } from "@kiste/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { client, projectsQuery, TOKENS_KEY } from "@/api";
import { Field, FormError, SelectField } from "@/components/form";
import { ErrorState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import {
  DEFAULT_EXPIRY,
  DEFAULT_SCOPES,
  defaultTokenName,
  EXPIRY_CHOICES,
  type ExpiryChoice,
  expiryDate,
} from "@/lib/tokens";

/** Das neue Token mit seinem Klartext; der lebt nur im Zustand des Dialogs (siehe `TokenDialog`). */
export type CreatedToken = { token: string; apiToken: ApiToken };

/** Gruppe von Auswahlkästchen mit Überschrift (`legend`) und Hinweis darunter. */
function Choices({
  legend,
  hint,
  children,
}: {
  legend: string;
  hint: ReactNode;
  children: ReactNode;
}) {
  const hintId = useId();
  return (
    <fieldset aria-describedby={hintId} className="grid min-w-0 gap-2">
      <legend className="mb-1 font-medium text-sm">{legend}</legend>
      {children}
      <p id={hintId} className="text-muted-foreground text-xs">
        {hint}
      </p>
    </fieldset>
  );
}

function Choice({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input
        type="checkbox"
        className="mt-0.5 size-4 shrink-0 accent-primary"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="min-w-0">
        <span className="block">{label}</span>
        {description && <span className="block text-muted-foreground text-xs">{description}</span>}
      </span>
    </label>
  );
}

/** Neue Auswahl: `value` ein- oder ausgeschaltet. */
const toggled = <T,>(set: ReadonlySet<T>, value: T, on: boolean) => {
  const next = new Set(set);
  if (on) next.add(value);
  else next.delete(value);
  return next;
};

/**
 * Formular für ein neues API-Token: Name, Scopes (mindestens einer), Projekte (keins gewählt heißt alle) und Laufzeit.
 * Ohne `agent` entsteht das Token für die angemeldete Person, sonst für den Agenten. Gelingt es, geht das Klartext-Token
 * an `onCreated`; im Cache der Anfrage bleibt nur das Token ohne Klartext (`ApiToken`), die Liste lädt neu.
 */
export function TokenForm({
  agent,
  onCreated,
  onPendingChange,
}: {
  agent?: Pick<Agent, "id" | "name">;
  onCreated: (created: CreatedToken) => void;
  /** Meldet, ob die Anfrage läuft: Solange sie läuft, darf der Dialog nicht zugehen (die Antwort trägt das Token). */
  onPendingChange: (pending: boolean) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const projects = useQuery(projectsQuery);
  // Vorbelegt, damit ein Klick auf „Anlegen“ genügt (#116): Name mit Datum, damit er je Rechner eindeutig bleibt, und alle
  // drei Scopes, weil ein Token nur zum Lesen die Ausnahme ist. Beides lässt sich vor dem Anlegen ändern.
  const [name, setName] = useState(() =>
    defaultTokenName(agent ? agent.name : t("tokens.form.defaultName")),
  );
  const [scopes, setScopes] = useState<ReadonlySet<TokenScope>>(() => new Set(DEFAULT_SCOPES));
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [expiry, setExpiry] = useState<ExpiryChoice>(DEFAULT_EXPIRY);

  const create = useMutation({
    // Offline nicht pausieren: Ein pausiertes Anlegen schickte seine Anfrage erst nach der Verbindung, wenn der Dialog längst zu
    // ist, und die Antwort mit dem Token ginge verloren. So scheitert es sofort und der Dialog zeigt den Fehler.
    networkMode: "always",
    mutationFn: async () => {
      onPendingChange(true);
      try {
        const body = {
          name: name.trim(),
          scopes: TOKEN_SCOPES.filter((scope) => scopes.has(scope)),
          projects: [...picked],
          expiresAt: expiryDate(expiry),
        };
        const created = unwrap(
          agent
            ? await client.api.POST("/agents/{id}/tokens", {
                params: { path: { id: agent.id } },
                body,
              })
            : await client.api.POST("/tokens", { body }),
        );
        // Der Klartext geht nur an den Dialog. Die Antwort der Mutation, die React Query ablegt, trägt ihn nicht.
        const { token, ...apiToken } = created;
        onCreated({ token, apiToken });
        return apiToken;
      } finally {
        // Mit der Antwort (oder dem Fehler) ist das Token im Dialog oder die Anfrage vorbei; das Neuladen der Liste danach
        // ist kein Grund, den Dialog festzuhalten.
        onPendingChange(false);
      }
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: TOKENS_KEY }),
  });

  // Archivierte Projekte bieten wir nicht an; „alle Projekte“ umfasst sie trotzdem.
  const choices = projects.data?.filter((project) => !project.archivedAt) ?? [];
  const projectHint =
    choices.length === 0
      ? t("tokens.form.projectsNone")
      : picked.size === 0
        ? t("tokens.form.projectsAll")
        : t("tokens.form.projectsSome", { count: picked.size });

  return (
    <form
      className="grid min-w-0 gap-4"
      aria-busy={create.isPending}
      onSubmit={(event) => {
        event.preventDefault();
        create.mutate();
      }}
    >
      <Field
        label={t("tokens.form.name")}
        hint={t("tokens.form.nameHint")}
        value={name}
        onChange={(event) => setName(event.target.value)}
        maxLength={TOKEN_NAME_MAX_LENGTH}
        required
      />
      <Choices legend={t("tokens.form.scopes")} hint={t("tokens.form.scopesHint")}>
        {TOKEN_SCOPES.map((scope) => (
          <Choice
            key={scope}
            label={t(`tokens.scope.${scope}`)}
            description={t(`tokens.scopeDescription.${scope}`)}
            checked={scopes.has(scope)}
            onChange={(on) => setScopes(toggled(scopes, scope, on))}
          />
        ))}
      </Choices>
      <Choices legend={t("tokens.form.projects")} hint={projectHint}>
        {projects.isPending ? (
          <p role="status" className="text-muted-foreground text-sm">
            {t("common.loading")}
          </p>
        ) : projects.isError ? (
          <ErrorState error={projects.error} onRetry={() => projects.refetch()} />
        ) : (
          <div className="grid max-h-40 gap-2 overflow-y-auto rounded-lg border p-2 empty:hidden">
            {choices.map((project) => (
              <Choice
                key={project.id}
                label={project.name}
                checked={picked.has(project.id)}
                onChange={(on) => setPicked(toggled(picked, project.id, on))}
              />
            ))}
          </div>
        )}
      </Choices>
      <SelectField
        label={t("tokens.form.expires")}
        value={expiry}
        onChange={(event) => setExpiry(event.target.value as ExpiryChoice)}
      >
        {EXPIRY_CHOICES.map((choice) => (
          <option key={choice} value={choice}>
            {t(`tokens.expiry.${choice}`)}
          </option>
        ))}
      </SelectField>
      <FormError error={create.error} scope="tokens" />
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline" disabled={create.isPending}>
            {t("common.cancel")}
          </Button>
        </DialogClose>
        <Button
          type="submit"
          disabled={create.isPending || scopes.size === 0 || !projects.isSuccess}
        >
          {t(create.isPending ? "tokens.form.submitting" : "tokens.form.submit")}
        </Button>
      </DialogFooter>
    </form>
  );
}

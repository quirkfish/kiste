import type { Agent, ApiToken, TokenScope } from "@kiste/api";
import { unwrap } from "@kiste/api";
import { minRole, TOKEN_NAME_MAX_LENGTH, TOKEN_SCOPES } from "@kiste/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { client, meQuery, projectsQuery, TOKENS_KEY } from "@/api";
import { Field, FormError, SelectField } from "@/components/form";
import { ErrorState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { NEVER_PAUSE } from "@/lib/mutation-mode";
import {
  allowedScopes,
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

/**
 * Ein Auswahlkästchen mit Beschriftung. Am Handy ist das Label die Tippfläche (mindestens 44 px hoch), das Kästchen bleibt
 * klein. Gesperrt (`disabled`) steht `note` als Grund darunter.
 */
function Choice({
  label,
  description,
  note,
  checked,
  disabled = false,
  onChange,
}: {
  label: string;
  description?: string;
  note?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-start gap-2 text-sm has-disabled:cursor-not-allowed max-lg:min-h-11 max-lg:items-center">
      <input
        type="checkbox"
        className="mt-0.5 size-4 shrink-0 accent-primary disabled:opacity-50 max-lg:mt-0"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className={disabled ? "min-w-0 opacity-60" : "min-w-0"}>
        <span className="block">{label}</span>
        {description && <span className="block text-muted-foreground text-xs">{description}</span>}
        {note && <span className="block text-muted-foreground text-xs italic">{note}</span>}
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
 * Ohne `agent` entsteht das Token für die angemeldete Person, sonst für den Agenten. Ein persönliches Token wirkt höchstens
 * mit der Rolle der Person (F-72, ADR 0016): Scopes, die keine Rolle der Projektauswahl zulässt (`allowedScopes`), sind
 * abgewählt, gesperrt und gehen nie an den Server; ohne erlaubten Scope lässt sich nichts anlegen. Gelingt es, geht das
 * Klartext-Token an `onCreated`; im Cache der Anfrage bleibt nur das Token ohne Klartext (`ApiToken`), die Liste lädt neu.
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
  const me = useQuery(meQuery);
  // Vorbelegt, damit ein Klick auf „Anlegen“ genügt (#116): Name mit Datum, damit er je Rechner eindeutig bleibt, und alle
  // drei Scopes, weil ein Token nur zum Lesen die Ausnahme ist. Beides lässt sich vor dem Anlegen ändern. `scopes` ist der
  // Wunsch; wirksam ist davon nur, was die Rolle in der Projektauswahl zulässt (`chosen`), so folgt die Vorbelegung der
  // Auswahl: Wer ein Projekt mit Schreibrecht abwählt, verliert `write`, und wählt er es wieder, ist es wieder da.
  const [name, setName] = useState(() =>
    defaultTokenName(agent ? agent.name : t("tokens.form.defaultName")),
  );
  const [scopes, setScopes] = useState<ReadonlySet<TokenScope>>(() => new Set(DEFAULT_SCOPES));
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [expiry, setExpiry] = useState<ExpiryChoice>(DEFAULT_EXPIRY);

  const isAdmin = me.data?.isAdmin ?? false;
  const list = projects.data ?? [];
  // Für Agenten zählt keine Rolle (sie wirken als Bearbeiter, ADR 0016); das Formular bleibt dort, wie es war.
  const allowed = agent
    ? TOKEN_SCOPES
    : allowedScopes(
        picked.size === 0 ? list : list.filter((project) => picked.has(project.id)),
        isAdmin,
      );
  const ready = projects.isSuccess && (agent !== undefined || me.isSuccess);
  // Solange Projekte oder Rolle laden, steht der Wunsch da (kein Flackern der Häkchen); gesendet wird erst danach.
  const chosen = TOKEN_SCOPES.filter(
    (scope) => scopes.has(scope) && (!ready || allowed.includes(scope)),
  );

  const create = useMutation({
    ...NEVER_PAUSE,
    mutationFn: async () => {
      onPendingChange(true);
      try {
        const body = {
          name: name.trim(),
          scopes: chosen,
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
  // Ein persönliches Token eines Menschen ohne Admin-Rechte reicht nur in seine eigenen Projekte (#175).
  const own = !agent && !isAdmin;
  const projectHint =
    choices.length === 0
      ? t(own ? "tokens.form.projectsNoneOwn" : "tokens.form.projectsNone")
      : picked.size === 0
        ? t(own ? "tokens.form.projectsAllOwn" : "tokens.form.projectsAll")
        : t("tokens.form.projectsSome", { count: picked.size });

  return (
    <form
      className="grid min-w-0 gap-4"
      aria-busy={create.isPending}
      onSubmit={(event) => {
        event.preventDefault();
        // Der Knopf ist dann schon gesperrt; ohne erlaubten Scope geht trotzdem nie etwas an den Server.
        if (!ready || chosen.length === 0) return;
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
      <Choices
        legend={t("tokens.form.scopes")}
        hint={t(
          ready && allowed.length === 0 ? "tokens.form.scopesNone" : "tokens.form.scopesHint",
        )}
      >
        {TOKEN_SCOPES.map((scope) => (
          <Choice
            key={scope}
            label={t(`tokens.scope.${scope}`)}
            description={t(`tokens.scopeDescription.${scope}`)}
            // Gesperrt, nicht versteckt: Die drei Scopes bleiben die vertraute Form, der Hinweis nennt die nötige Rolle.
            note={
              ready && !allowed.includes(scope)
                ? t("tokens.form.scopeNeedsRole", { role: t(`roles.${minRole([scope])}`) })
                : undefined
            }
            checked={chosen.includes(scope)}
            disabled={ready && !allowed.includes(scope)}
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
        <Button type="submit" disabled={create.isPending || chosen.length === 0 || !ready}>
          {t(create.isPending ? "tokens.form.submitting" : "tokens.form.submit")}
        </Button>
      </DialogFooter>
    </form>
  );
}

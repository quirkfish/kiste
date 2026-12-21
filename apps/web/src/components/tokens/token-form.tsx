import { AGENT_TOKEN_SCOPES, minRole, TOKEN_NAME_MAX_LENGTH, TOKEN_SCOPES } from "@kiste/core";
import type { Agent, ApiToken, TokenScope } from "@quirkfish/kiste-api";
import { unwrap } from "@quirkfish/kiste-api";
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
  TOKEN_CREATE_TIMEOUT_MS,
} from "@/lib/tokens";

/** The new token with its plaintext, which lives only in the dialog's state (see `TokenDialog`). */
export type CreatedToken = { token: string; apiToken: ApiToken };

/** Group of checkboxes with a heading (`legend`) and a hint below. */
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
 * A checkbox with label. On phones the whole row is the tap target (at least 44 px tall), the box stays small. The name is
 * only the label (`aria-labelledby`); the description and, when disabled, `note` (the reason) follow as its description
 * (`aria-describedby`), so a screen reader does not read a long sentence as the name of every checkbox.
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
  const labelId = useId();
  const descriptionId = useId();
  const noteId = useId();
  const describedBy = [description && descriptionId, note && noteId].filter(Boolean).join(" ");
  return (
    <label className="flex items-start gap-2 text-sm has-disabled:cursor-not-allowed max-lg:min-h-11 max-lg:items-center">
      <input
        type="checkbox"
        className="mt-0.5 size-4 shrink-0 accent-primary disabled:opacity-50 max-lg:mt-0"
        checked={checked}
        disabled={disabled}
        aria-labelledby={labelId}
        aria-describedby={describedBy || undefined}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className={disabled ? "min-w-0 opacity-60" : "min-w-0"}>
        <span id={labelId} className="block">
          {label}
        </span>
        {description && (
          <span id={descriptionId} className="block text-muted-foreground text-xs">
            {description}
          </span>
        )}
        {note && (
          <span id={noteId} className="block text-muted-foreground text-xs italic">
            {note}
          </span>
        )}
      </span>
    </label>
  );
}

/** New selection: `value` toggled on or off. */
const toggled = <T,>(set: ReadonlySet<T>, value: T, on: boolean) => {
  const next = new Set(set);
  if (on) next.add(value);
  else next.delete(value);
  return next;
};

/**
 * Form for a new API token: name, scopes (at least one), projects (none selected means all) and lifetime. Without
 * `agent` the token is for the signed-in person, otherwise for the agent. A personal token acts at most with the
 * person's role (F-72, ADR 0016): scopes that no role in the project selection allows (`allowedScopes`) are unchecked,
 * disabled and never sent to the server; without an allowed scope nothing can be created. On success the plaintext
 * token goes to `onCreated`; the request's cache keeps only the token without plaintext (`ApiToken`), the list reloads.
 */
export function TokenForm({
  agent,
  onCreated,
  onPendingChange,
}: {
  agent?: Pick<Agent, "id" | "name">;
  onCreated: (created: CreatedToken) => void;
  /** Reports whether the request is running: while it is, the dialog must not close (the response carries the token). */
  onPendingChange: (pending: boolean) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const projects = useQuery(projectsQuery);
  const me = useQuery(meQuery);
  // Prefilled so a single click on "Create" is enough: a name with the date so it stays unique per machine, and read,
  // write and comment, because a read-only token is the exception (`verdict` is never prefilled, issue #35). Both can be changed before creating. `scopes` is the
  // wish; only what the role allows in the project selection takes effect (`chosen`), so the prefill follows the
  // selection: deselecting a project with write access drops `write`, and selecting it again brings it back.
  const [name, setName] = useState(() =>
    defaultTokenName(agent ? agent.name : t("tokens.form.defaultName")),
  );
  const [scopes, setScopes] = useState<ReadonlySet<TokenScope>>(() => new Set(DEFAULT_SCOPES));
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [expiry, setExpiry] = useState<ExpiryChoice>(DEFAULT_EXPIRY);

  const isAdmin = me.data?.isAdmin ?? false;
  const list = projects.data ?? [];
  // Agents never judge, so their tokens never offer `verdict` (issue #35).
  const offered: readonly TokenScope[] = agent ? AGENT_TOKEN_SCOPES : TOKEN_SCOPES;
  // No role applies to agents (they act as editors, ADR 0016); the form stays as it was there.
  const allowed: readonly TokenScope[] = agent
    ? AGENT_TOKEN_SCOPES
    : allowedScopes(
        picked.size === 0 ? list : list.filter((project) => picked.has(project.id)),
        isAdmin,
      );
  const ready = projects.isSuccess && (agent !== undefined || me.isSuccess);
  // While projects or the role are loading, the wish is shown (no flickering checkmarks); sending waits until after.
  const chosen = offered.filter(
    (scope) => scopes.has(scope) && (!ready || allowed.includes(scope)),
  );

  const create = useMutation({
    ...NEVER_PAUSE,
    mutationFn: async () => {
      onPendingChange(true);
      // A request that never answers must not lock the dialog for good.
      const signal = AbortSignal.timeout(TOKEN_CREATE_TIMEOUT_MS);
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
                signal,
              })
            : await client.api.POST("/tokens", { body, signal }),
        );
        // The plaintext goes only to the dialog. The mutation response React Query stores does not carry it.
        const { token, ...apiToken } = created;
        onCreated({ token, apiToken });
        return apiToken;
      } catch (err) {
        // The abort error's text depends on the browser; our own code maps to `tokens.errors.timeout`.
        if (signal.aborted) throw new Error("timeout");
        throw err;
      } finally {
        // With the response (or the error) the token is in the dialog or the request is over; reloading the list
        // afterwards is no reason to hold the dialog open.
        onPendingChange(false);
      }
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: TOKENS_KEY }),
  });

  // We do not offer archived projects; "all projects" includes them anyway.
  const choices = projects.data?.filter((project) => !project.archivedAt) ?? [];
  // A personal token of a human without admin rights only reaches into their own projects.
  const own = !agent && !isAdmin;
  // Only archived projects: there are projects, just none to choose; "nothing selected" still means all of them.
  const projectHint =
    list.length === 0
      ? t(own ? "tokens.form.projectsNoneOwn" : "tokens.form.projectsNone")
      : choices.length === 0
        ? t(own ? "tokens.form.projectsOnlyArchivedOwn" : "tokens.form.projectsOnlyArchived")
        : picked.size === 0
          ? t(own ? "tokens.form.projectsAllOwn" : "tokens.form.projectsAll")
          : t("tokens.form.projectsSome", { count: picked.size });

  return (
    <form
      className="grid min-w-0 gap-4"
      aria-busy={create.isPending}
      onSubmit={(event) => {
        event.preventDefault();
        // The button is already disabled then; without an allowed scope nothing is ever sent to the server anyway.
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
        {offered.map((scope) => (
          <Choice
            key={scope}
            label={t(`tokens.scope.${scope}`)}
            description={t(`tokens.scopeDescription.${scope}`)}
            // Disabled, not hidden: the scopes keep their familiar layout, the hint names the required role.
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
      {/* The button's text changes too, but a screen reader does not announce a disabled button's new text. */}
      <p aria-live="polite" className="sr-only">
        {create.isPending ? t("tokens.form.submitting") : ""}
      </p>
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

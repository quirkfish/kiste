// Öffentliche Endpunkte der Konto-Links für den Fake-Server (siehe `test-utils.tsx`), nach dem Vorbild des echten Servers
// (#196, #201): nachschlagen und einlösen ohne Anmeldung. Unbekannt, benutzt, abgelaufen und widerrufen ergeben dieselbe
// 404 `link_invalid`; ein vergebener oder reservierter Handle lässt den Link gültig; der Reset setzt nur das Passwort.
// #203 und #204 erweitern die Datei um die Verwaltung.
import type { User } from "@kiste/api";
import {
  HANDLE_MAX_LENGTH,
  HANDLE_PATTERN,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  RESERVED_HANDLES,
} from "@kiste/core";

const EXPIRES = "2099-01-01T00:00:00.000Z";

/** Ein Konto-Link des Fakes; `state` macht ihn ungültig (für den Server sind alle vier Fälle gleich). */
export type FakeLink = { state?: "used" | "expired" | "revoked" } & (
  | { kind: "invite"; suggestedName?: string; invitedBy?: { handle: string; name: string } | null }
  | { kind: "reset"; account: User }
);

export type AccountsData = {
  /** Links je Klartext-Token. */
  links: Record<string, FakeLink>;
  /** Vergebene Handles (die angemeldete Person, Benutzer, Agenten). */
  takenHandles: string[];
  /** Das Einlösen meldet an: Der Fake ist danach als `user` angemeldet. */
  signIn: (user: User) => void;
};

const error = (status: number, code: string) =>
  Response.json({ error: { code, message: code } }, { status });

const INVALID = () => error(404, "link_invalid");

/** `POST /account-links/lookup` und `POST /account-links/redeem`; `undefined` für alle anderen Routen. */
export function accountsApi(
  data: AccountsData,
  route: string,
  body: Record<string, unknown> | undefined,
) {
  if (route !== "POST /account-links/lookup" && route !== "POST /account-links/redeem") {
    return undefined;
  }
  const link = data.links[String(body?.token ?? "")];
  if (!link || link.state) return INVALID();

  if (route === "POST /account-links/lookup") {
    if (link.kind === "reset") {
      const { handle, name } = link.account;
      return Response.json({ kind: "reset", expiresAt: EXPIRES, account: { handle, name } });
    }
    return Response.json({
      kind: "invite",
      expiresAt: EXPIRES,
      ...(link.suggestedName === undefined ? {} : { suggestedName: link.suggestedName }),
      invitedBy: link.invitedBy ?? null,
    });
  }

  // Wie der Server: erst das Passwort (Schema), dann Token, dann Handle.
  const password = String(body?.password ?? "");
  if (password.length < PASSWORD_MIN_LENGTH) return error(422, "password_too_short");
  if (password.length > PASSWORD_MAX_LENGTH) return error(422, "password_too_long");

  if (link.kind === "reset") {
    if (body?.handle !== undefined || body?.name !== undefined) return error(422, "invalid");
    link.state = "used";
    data.signIn(link.account);
    return Response.json(link.account, { status: 200 });
  }

  const handle = String(body?.handle ?? "")
    .trim()
    .toLowerCase();
  const name = String(body?.name ?? "").trim();
  if (!name || !HANDLE_PATTERN.test(handle) || handle.length > HANDLE_MAX_LENGTH) {
    return error(422, "invalid");
  }
  if (RESERVED_HANDLES.includes(handle)) return error(422, "handle_reserved");
  if (data.takenHandles.includes(handle)) return error(409, "handle_taken");
  link.state = "used";
  data.takenHandles.push(handle);
  const user: User = { id: `user-${handle}`, handle, name, kind: "human", isAdmin: false };
  data.signIn(user);
  return Response.json(user, { status: 201 });
}

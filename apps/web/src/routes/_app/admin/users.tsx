import type { Account } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { accountsQuery } from "@/api";
import { AccountCard } from "@/components/accounts/account-card";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { hardError } from "@/lib/errors";

/**
 * Benutzer (F-70, F-71, ADR 0017): alle Menschen, auch deaktivierte, mit Deaktivieren, Aktivieren und Admin-Recht. Nur
 * für Admins; das Tor des Verwaltungsbereichs (`admin.tsx`) zeigt allen anderen die 404-Seite. Agenten stehen nebenan.
 */
export const Route = createFileRoute("/_app/admin/users")({ component: UsersPage });

function UsersPage() {
  const { t } = useTranslation();
  const accounts = useQuery(accountsQuery);

  return (
    <div className="max-w-3xl">
      <h1 className="mb-2 font-semibold text-2xl">{t("users.title")}</h1>
      <p className="mb-4 text-muted-foreground text-sm">{t("users.intro")}</p>
      {accounts.isPending ? (
        <LoadingState />
      ) : hardError(accounts) ? (
        <ErrorState error={accounts.error} onRetry={() => accounts.refetch()} />
      ) : (
        <AccountList accounts={accounts.data} />
      )}
    </div>
  );
}

function AccountList({ accounts }: { accounts: Account[] }) {
  const { t } = useTranslation();
  if (accounts.length === 0) return <EmptyState title={t("users.empty")} />;
  return (
    <ul className="grid gap-3" aria-label={t("users.list")}>
      {accounts.map((account) => (
        <AccountCard key={account.id} account={account} />
      ))}
    </ul>
  );
}

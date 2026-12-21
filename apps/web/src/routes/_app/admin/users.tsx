import type { Account } from "@quirkfish/kiste-api";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { accountsQuery } from "@/api";
import { AccountCard } from "@/components/accounts/account-card";
import { InvitationList } from "@/components/invitations/invitation-list";
import { InviteDialog } from "@/components/invitations/invite-dialog";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { hardError } from "@/lib/errors";

/**
 * Users (F-70, F-71, ADR 0017): all people, including deactivated ones, with deactivate, activate and admin rights. Admins
 * only; the admin area's gate (`admin.tsx`) shows everyone else the 404 page. Agents are on the neighbouring tab. Below
 * that the invitations with "Invite person".
 */
export const Route = createFileRoute("/_app/admin/users")({ component: UsersPage });

function UsersPage() {
  const { t } = useTranslation();
  const accounts = useQuery(accountsQuery);
  const invitationsHeading = useId();

  return (
    <div className="max-w-3xl">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-semibold text-2xl">{t("users.title")}</h1>
        <InviteDialog>
          <Button>{t("invitations.invite")}</Button>
        </InviteDialog>
      </div>
      <p className="mb-4 text-muted-foreground text-sm">{t("users.intro")}</p>
      {accounts.isPending ? (
        <LoadingState />
      ) : hardError(accounts) ? (
        <ErrorState error={accounts.error} onRetry={() => accounts.refetch()} />
      ) : (
        <AccountList accounts={accounts.data} />
      )}
      <section aria-labelledby={invitationsHeading} className="mt-8">
        <h2 id={invitationsHeading} className="mb-2 font-semibold text-xl">
          {t("invitations.title")}
        </h2>
        <p className="mb-4 text-muted-foreground text-sm">{t("invitations.intro")}</p>
        <InvitationList />
      </section>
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

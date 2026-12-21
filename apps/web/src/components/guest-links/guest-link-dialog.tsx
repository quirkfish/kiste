import { SHARE_LINK_LABEL_MAX_LENGTH } from "@kiste/core";
import { type Asset, unwrap } from "@quirkfish/kiste-api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { client, GUEST_LINKS_KEY, versionsQuery } from "@/api";
import { Field, FormError, SelectField } from "@/components/form";
import { SecretDialog, type SecretGuard } from "@/components/invitations/secret-dialog";
import { ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import {
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { hardError } from "@/lib/errors";
import {
  GUEST_LINK_DAYS,
  GUEST_LINK_DEFAULT_DAYS,
  type GuestLinkDays,
  guestLinkBody,
  sharesExtraFiles,
  urlWarnings,
} from "@/lib/guest-links";
import { NEVER_PAUSE } from "@/lib/mutation-mode";
import { type CreatedGuestLink, GuestLinkCreated } from "./guest-link-created";
import { GuestLinkWarnings } from "./guest-link-warnings";

/**
 * "Create guest link" dialog (F-76, ADR 0019) on the asset; `children` is the trigger, `version` the displayed version
 * (preselected). First the form, after creation the one-time display of the link (`GuestLinkCreated`). Only the
 * dialog's content holds the link: not the query or mutation cache, not the page, not browser storage. Closing discards
 * it; a new dialog starts with the form. Closing rules as in `TokenDialog` (`SecretDialog`). Without `children` the
 * caller controls the dialog with `open` and `onOpenChange` (e.g. from a menu).
 */
export function GuestLinkDialog({
  asset,
  version,
  children,
  open: controlled,
  onOpenChange,
}: {
  asset: Pick<Asset, "id" | "name">;
  version: number;
  children?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [own, setOwn] = useState(false);
  const open = controlled ?? own;
  const setOpen = onOpenChange ?? setOwn;
  return (
    <SecretDialog open={open} onOpenChange={setOpen} trigger={children}>
      {(guard) => <GuestLinkDialogBody asset={asset} version={version} guard={guard} />}
    </SecretDialog>
  );
}

function GuestLinkDialogBody({
  asset,
  version,
  guard,
}: {
  asset: Pick<Asset, "id" | "name">;
  version: number;
  guard: SecretGuard;
}) {
  const { t } = useTranslation();
  const [created, setCreated] = useState<CreatedGuestLink>();

  if (created) return <GuestLinkCreated link={created} onDone={guard.close} />;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("guestLinks.dialog.title")}</DialogTitle>
        <DialogDescription>
          {t("guestLinks.dialog.description", { name: asset.name })}
        </DialogDescription>
      </DialogHeader>
      <GuestLinkForm
        assetId={asset.id}
        shown={version}
        onPendingChange={guard.onPendingChange}
        onCreated={(link) => {
          setCreated(link);
          guard.onShown();
        }}
      />
    </>
  );
}

/**
 * Guest link form: version (all versions of the asset, newest first, the displayed one preselected), expiry (1, 7, 30
 * or 90 days, 7 preselected) and label (empty). Plus an honest statement of what guests get, and the warnings based on
 * the page address. The button is disabled while the request runs: there is no `Idempotency-Key`, so a double click
 * would create two links. On success link, version and expiry go to `onCreated`; what React Query stores does not carry
 * the link.
 */
function GuestLinkForm({
  assetId,
  shown,
  onCreated,
  onPendingChange,
}: {
  assetId: string;
  shown: number;
  onCreated: (link: CreatedGuestLink) => void;
  onPendingChange: (pending: boolean) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const versions = useQuery(versionsQuery(assetId));
  const [number, setNumber] = useState(shown);
  const [days, setDays] = useState<GuestLinkDays>(GUEST_LINK_DEFAULT_DAYS);
  const [label, setLabel] = useState("");
  const selected = versions.data?.find((v) => v.number === number);
  const choices = [...(versions.data ?? [])].sort((a, b) => b.number - a.number);

  const create = useMutation({
    ...NEVER_PAUSE,
    mutationFn: async () => {
      onPendingChange(true);
      try {
        const result = unwrap(
          await client.api.POST("/share-links", {
            body: guestLinkBody({ assetId, version: number, expiresInDays: days, label }),
          }),
        );
        // The link carries the token; it goes to the dialog only.
        const { url, ...link } = result;
        onCreated({ url, version: link.version, expiresAt: link.expiresAt });
        return link;
      } finally {
        onPendingChange(false);
      }
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: GUEST_LINKS_KEY }),
  });

  if (versions.isPending) return <LoadingState rows={2} rowClassName="h-10" />;
  if (hardError(versions)) {
    return <ErrorState error={versions.error} onRetry={() => versions.refetch()} />;
  }

  return (
    <form
      className="grid min-w-0 gap-4"
      aria-busy={create.isPending}
      onSubmit={(event) => {
        event.preventDefault();
        if (!create.isPending) create.mutate();
      }}
    >
      <SelectField
        label={t("guestLinks.form.version")}
        hint={t("guestLinks.form.versionHint")}
        value={number}
        onChange={(event) => setNumber(Number(event.target.value))}
      >
        {choices.map((choice) => (
          <option key={choice.number} value={choice.number}>
            {t("guestLinks.form.versionOption", { number: choice.number })}
          </option>
        ))}
      </SelectField>
      <SelectField
        label={t("guestLinks.form.expires")}
        value={days}
        onChange={(event) => setDays(Number(event.target.value) as GuestLinkDays)}
      >
        {GUEST_LINK_DAYS.map((choice) => (
          <option key={choice} value={choice}>
            {t("guestLinks.form.days", { count: choice })}
          </option>
        ))}
      </SelectField>
      <Field
        label={t("guestLinks.form.label")}
        hint={t("guestLinks.form.labelHint", { max: SHARE_LINK_LABEL_MAX_LENGTH })}
        value={label}
        onChange={(event) => setLabel(event.target.value)}
        maxLength={SHARE_LINK_LABEL_MAX_LENGTH}
      />
      <p className="text-muted-foreground text-sm">
        {t(
          sharesExtraFiles(selected) ? "guestLinks.form.exposureGltf" : "guestLinks.form.exposure",
        )}
      </p>
      <GuestLinkWarnings
        warnings={urlWarnings(window.location.origin)}
        texts="guestLinks.precheck"
      />
      <FormError error={create.error} scope="guestLinks" />
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline" disabled={create.isPending}>
            {t("common.cancel")}
          </Button>
        </DialogClose>
        <Button type="submit" disabled={create.isPending || !selected}>
          {t(create.isPending ? "guestLinks.form.submitting" : "guestLinks.form.submit")}
        </Button>
      </DialogFooter>
    </form>
  );
}

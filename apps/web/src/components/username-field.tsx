import { HANDLE_MAX_LENGTH, HANDLE_PATTERN } from "@kiste/core";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Field } from "@/components/form";
import { suggestHandle } from "@/lib/agents";

/** The username belonging to `name`: it follows the name until edited by hand. */
export function useUsername(name: string) {
  const [edited, setEdited] = useState<string>();
  return [edited ?? suggestHandle(name), setEdited] as const;
}

/**
 * Field for a new username (`handle` in the API), for setup, invitations and agents. The "@" in front of it shows what
 * it is for; typed along or in capitals, the server would refuse it, so both are corrected while typing.
 */
export function UsernameField({
  hint,
  value,
  onChange,
  autoComplete,
}: {
  hint: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete?: string;
}) {
  const { t } = useTranslation();
  return (
    <Field
      label={t("auth.handle")}
      hint={hint}
      prefix="@"
      name="handle"
      // The browser shows the title when the pattern does not match.
      title={t("auth.handleFormat")}
      value={value}
      onChange={(event) => onChange(event.target.value.replace(/^@+/, "").toLowerCase())}
      autoComplete={autoComplete}
      autoCapitalize="none"
      spellCheck={false}
      pattern={HANDLE_PATTERN.source}
      maxLength={HANDLE_MAX_LENGTH}
      required
    />
  );
}

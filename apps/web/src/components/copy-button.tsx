import { CheckIcon, CopyIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { copyText } from "@/lib/clipboard";

export type CopyState = "idle" | "copied" | "failed";

/**
 * Copying with feedback: `copy` writes `text` to the clipboard, `state` is then "copied" or "failed" for two seconds.
 * For buttons that look different from `CopyButton` (the icon button in the text viewer's toolbar).
 */
export function useCopy(text: string) {
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    setState((await copyText(text)) ? "copied" : "failed");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 2000);
  }

  return { state, copy };
}

/** Announces the result of copying to screen readers (the button's own text change is not always announced). */
export function CopyStatus({ state }: { state: CopyState }) {
  const { t } = useTranslation();
  return (
    <span role="status" className="sr-only">
      {state === "idle" ? "" : t(`common.copy.${state}`)}
    </span>
  );
}

/**
 * Copies `text` to the clipboard and announces the result to screen readers too. `label` names what is copied
 * ("Copy token"); after the click it briefly reads "Copied" or "Copy failed". Visibly it shows "Copy" or, if given,
 * `children` (e.g. "Copy reference").
 */
export function CopyButton({
  text,
  label,
  children,
  size = "xs",
}: {
  text: string;
  label: string;
  children?: ReactNode;
  size?: "xs" | "sm";
}) {
  const { t } = useTranslation();
  const { state, copy } = useCopy(text);

  return (
    <>
      <Button type="button" variant="outline" size={size} aria-label={label} onClick={copy}>
        {state === "copied" ? <CheckIcon /> : <CopyIcon />}
        {state === "idle" && children ? children : t(`common.copy.${state}`)}
      </Button>
      <CopyStatus state={state} />
    </>
  );
}

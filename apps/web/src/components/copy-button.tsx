import { CheckIcon, CopyIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { copyText } from "@/lib/clipboard";

type CopyState = "idle" | "copied" | "failed";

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
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    setState((await copyText(text)) ? "copied" : "failed");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 2000);
  }

  return (
    <>
      <Button type="button" variant="outline" size={size} aria-label={label} onClick={copy}>
        {state === "copied" ? <CheckIcon /> : <CopyIcon />}
        {state === "idle" && children ? children : t(`common.copy.${state}`)}
      </Button>
      <span role="status" className="sr-only">
        {state === "idle" ? "" : t(`common.copy.${state}`)}
      </span>
    </>
  );
}

import { CheckIcon, CopyIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { copyText } from "@/lib/clipboard";

type CopyState = "idle" | "copied" | "failed";

/**
 * Kopiert `text` in die Zwischenablage und meldet das Ergebnis auch Screenreadern. `label` benennt, was kopiert wird
 * („Token kopieren“); nach dem Klick steht kurz „Kopiert“ bzw. „Kopieren fehlgeschlagen“ da. Sichtbar steht „Kopieren“
 * oder, wenn gegeben, `children` (etwa „Referenz kopieren“).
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

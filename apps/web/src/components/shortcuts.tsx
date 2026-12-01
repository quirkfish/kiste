import {
  createContext,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  HELP_KEY,
  ignoresShortcuts,
  isStageShortcut,
  KEY_NAMES,
  type Shortcut,
  type StageShortcut,
} from "@/lib/shortcuts";

/** Returns the shortcuts of one part of the page as they apply right now. */
type Source = () => readonly (Shortcut | StageShortcut)[];

const Registry = createContext<((source: Source) => () => void) | null>(null);
/** Opens the overview (for a "?" button on the page). */
const OpenHelp = createContext<(() => void) | null>(null);

/** A key as shown in the help: the character itself, Space, Enter, Esc and arrows by name. */
function Key({ children }: { children: string }) {
  const { t } = useTranslation();
  const name = KEY_NAMES[children];
  return (
    <kbd className="rounded border bg-secondary px-1.5 py-0.5 font-mono text-xs">
      {name ? t(`shortcuts.keys.${name}`) : children}
    </kbd>
  );
}

/**
 * Merges consecutive digits with the same description into one row ("1–9 Select candidate" instead of nine rows); a
 * single digit stays as it is.
 */
function digitRanges<T extends { key: string; description: string }>(rows: [string, T][]) {
  const out: [string, { key: string; description: string }][] = [];
  for (const row of rows) {
    const [, shortcut] = row;
    const last = out.at(-1);
    const lastKey = last?.[1].key.split("–").at(-1) ?? "";
    if (
      last &&
      /^\d$/.test(shortcut.key) &&
      /^\d$/.test(lastKey) &&
      Number(shortcut.key) === Number(lastKey) + 1 &&
      last[1].description === shortcut.description
    ) {
      const first = last[1].key.split("–")[0];
      out[out.length - 1] = [last[0], { ...last[1], key: `${first}–${shortcut.key}` }];
    } else {
      out.push(row);
    }
  }
  return out;
}

/**
 * An overview of all shortcuts the page currently binds, plus the shortcut for this overview itself.
 * The list is built on open from what `useShortcuts` has registered so far.
 */
function ShortcutHelp({
  open,
  onOpenChange,
  shortcuts,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shortcuts: () => readonly (Shortcut | StageShortcut)[];
}) {
  const { t } = useTranslation();
  // With two shortcuts on the same key the first wins (that is how the provider dispatches), so only it is listed. A
  // stage's shortcut is separate: it applies only there and hides nothing.
  const list = new Map<string, Shortcut | StageShortcut>();
  for (const shortcut of open ? shortcuts() : []) {
    const id = `${isStageShortcut(shortcut) ? "stage:" : ""}${shortcut.key}`;
    if (!list.has(id)) list.set(id, shortcut);
  }
  const rows: [string, { key: string; description: string }][] = [
    ...digitRanges([...list]),
    [HELP_KEY, { key: HELP_KEY, description: "shortcuts.help" }],
  ];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("shortcuts.title")}</DialogTitle>
          <DialogDescription>{t("shortcuts.description")}</DialogDescription>
        </DialogHeader>
        <dl className="grid gap-2">
          {rows.map(([id, shortcut]) => (
            <div key={id} className="flex items-center gap-3">
              <dt className="w-16 shrink-0">
                <Key>{shortcut.key}</Key>
              </dt>
              <dd>{t(shortcut.description)}</dd>
            </div>
          ))}
        </dl>
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t("common.close")}
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Receives the page's key presses and dispatches them to the shortcuts registered via `useShortcuts`; `?` opens the
 * overview as long as at least one shortcut is bound. Mounted once over the whole app.
 */
export function ShortcutsProvider({ children }: { children: ReactNode }) {
  const sources = useRef(new Set<Source>());
  const [helpOpen, setHelpOpen] = useState(false);
  const register = useCallback((source: Source) => {
    sources.current.add(source);
    return () => void sources.current.delete(source);
  }, []);
  const all = useCallback(() => [...sources.current].flatMap((source) => source()), []);
  const openHelp = useCallback(() => setHelpOpen(true), []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (ignoresShortcuts(event)) return;
      const shortcuts = all();
      if (shortcuts.length === 0) return;
      // The page does not dispatch a stage's shortcuts: the stage handles the key itself.
      const page = shortcuts.filter((shortcut): shortcut is Shortcut => !isStageShortcut(shortcut));
      const found =
        event.key === HELP_KEY
          ? { handler: () => setHelpOpen(true) }
          : page.find((shortcut) => shortcut.key === event.key);
      if (!found) return;
      // Otherwise the character ends up in the field the handler just focused.
      event.preventDefault();
      found.handler();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [all]);

  return (
    <Registry value={register}>
      <OpenHelp value={openHelp}>
        {children}
        <ShortcutHelp open={helpOpen} onOpenChange={setHelpOpen} shortcuts={all} />
      </OpenHelp>
    </Registry>
  );
}

/**
 * Registers keyboard shortcuts while the component is mounted; `?` then lists them in the page's overview. Each
 * shortcut has the key (`KeyboardEvent.key`), a translation key as description, and the handler. They are inactive
 * while an input, a dialog or a viewer stage has focus or Ctrl/Meta/Alt is held (see `ignoresShortcuts`). The list may
 * be rebuilt on every render; a shortcut applies only while it is in the current list (e.g. `enabled ? [...] : []`).
 */
export function useShortcuts(shortcuts: readonly (Shortcut | StageShortcut)[]) {
  const register = use(Registry);
  const latest = useRef(shortcuts);
  latest.current = shortcuts;
  useEffect(() => register?.(() => latest.current), [register]);
}

/** Opens the shortcut overview like `?` does (for a visible button); does nothing outside the provider. */
export function useOpenShortcutHelp(): () => void {
  return use(OpenHelp) ?? noop;
}
const noop = () => {};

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

/** Liefert die Kürzel einer Stelle der Seite, so wie sie in diesem Moment gelten. */
type Source = () => readonly (Shortcut | StageShortcut)[];

const Registry = createContext<((source: Source) => () => void) | null>(null);

/** Taste, wie sie in der Hilfe steht: Zeichen selbst, Leertaste, Enter, Esc und Pfeile mit ihrem Namen. */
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
 * Eine Übersicht aller Kürzel, die die Seite gerade belegt, mit dem Kürzel für diese Übersicht selbst.
 * Die Liste entsteht beim Öffnen aus dem, was `useShortcuts` bis dahin angemeldet hat.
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
  // Bei zwei Kürzeln auf derselben Taste gilt das erste (so verteilt der Provider), also steht nur es da. Das einer
  // Bühne ist ein eigenes: Es gilt nur dort und verdeckt nichts.
  const list = new Map<string, Shortcut | StageShortcut>();
  for (const shortcut of open ? shortcuts() : []) {
    const id = `${isStageShortcut(shortcut) ? "stage:" : ""}${shortcut.key}`;
    if (!list.has(id)) list.set(id, shortcut);
  }
  const rows: [string, { key: string; description: string }][] = [
    ...list,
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
 * Nimmt die Tasten der Seite an und verteilt sie an die Kürzel, die `useShortcuts` angemeldet hat; `?` öffnet die
 * Übersicht, solange mindestens ein Kürzel belegt ist. Liegt einmal über der ganzen App.
 */
export function ShortcutsProvider({ children }: { children: ReactNode }) {
  const sources = useRef(new Set<Source>());
  const [helpOpen, setHelpOpen] = useState(false);
  const register = useCallback((source: Source) => {
    sources.current.add(source);
    return () => void sources.current.delete(source);
  }, []);
  const all = useCallback(() => [...sources.current].flatMap((source) => source()), []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (ignoresShortcuts(event)) return;
      const shortcuts = all();
      if (shortcuts.length === 0) return;
      // Die Kürzel einer Bühne verteilt die Seite nicht: Sie behandelt die Taste selbst.
      const page = shortcuts.filter((shortcut): shortcut is Shortcut => !isStageShortcut(shortcut));
      const found =
        event.key === HELP_KEY
          ? { handler: () => setHelpOpen(true) }
          : page.find((shortcut) => shortcut.key === event.key);
      if (!found) return;
      // Sonst landet das Zeichen in dem Feld, das der Handler gerade fokussiert hat.
      event.preventDefault();
      found.handler();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [all]);

  return (
    <Registry value={register}>
      {children}
      <ShortcutHelp open={helpOpen} onOpenChange={setHelpOpen} shortcuts={all} />
    </Registry>
  );
}

/**
 * Meldet Tastenkürzel an, solange die Komponente da ist; `?` zeigt sie danach in der Übersicht der Seite. Jedes
 * Kürzel hat die Taste (`KeyboardEvent.key`), einen Übersetzungsschlüssel als Beschreibung und den Handler.
 * Ruhen sie, wenn ein Eingabefeld, ein Dialog oder eine Viewer-Bühne den Fokus hat oder Strg/Meta/Alt gedrückt
 * ist (siehe `ignoresShortcuts`). Die Liste darf bei jedem Rendern neu entstehen; ein Kürzel gilt nur, solange es
 * in der aktuellen Liste steht (z. B. `enabled ? [...] : []`).
 */
export function useShortcuts(shortcuts: readonly (Shortcut | StageShortcut)[]) {
  const register = use(Registry);
  const latest = useRef(shortcuts);
  latest.current = shortcuts;
  useEffect(() => register?.(() => latest.current), [register]);
}

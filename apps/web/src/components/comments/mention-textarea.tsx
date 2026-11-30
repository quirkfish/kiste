import type { UserRef } from "@kiste/api";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { BotIcon, UserIcon } from "lucide-react";
import {
  type ComponentProps,
  type KeyboardEvent,
  type RefObject,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { userSuggestionsQuery } from "@/api";
import { Textarea } from "@/components/ui/textarea";
import { useDebounced } from "@/lib/hooks";
import { insertMention, mentionTrigger } from "@/lib/mentions";
import { cn } from "@/lib/utils";

/** Mehr Vorschläge passen auf dem Handy nicht auf den Bildschirm. */
const MAX_OPTIONS = 6;

/** Wie der Server: Handle oder Name beginnt mit dem Getippten (ohne Groß/klein). */
const matches = (prefix: string) => (user: UserRef) =>
  user.handle.toLowerCase().startsWith(prefix) || user.name.toLowerCase().startsWith(prefix);

/**
 * Mehrzeiliges Feld mit @-Vervollständigung (ARIA-Combobox mit Listbox): Nach `@` und ein paar Buchstaben erscheinen
 * Menschen und Agenten, deren Handle oder Name so beginnt. Pfeil hoch/runter wählt, Enter oder Tab fügt `@handle`
 * ein, Esc schließt die Liste (der Text bleibt); Klick oder Tipp wählen ebenfalls. Anfragen folgen dem Tippen
 * erst nach einer kurzen Pause. Strg/Cmd+Enter ruft `onSubmit` auf. Esc ohne offene Liste ruft `onEscape` auf.
 */
export function MentionTextarea({
  textareaRef,
  value,
  onChange,
  onSubmit,
  onEscape,
  project,
  ...props
}: {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** Projekt (Slug) des Assets: Vorgeschlagen werden nur, wer es sieht (Mitglieder und Agenten). */
  project?: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  onEscape?: () => void;
} & Omit<ComponentProps<typeof Textarea>, "value" | "onChange" | "ref">) {
  const { t } = useTranslation();
  const listId = useId();
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  // Position des `@`, dessen Liste jemand mit Esc geschlossen hat; sie bleibt zu, bis eine andere Erwähnung beginnt.
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const nextCaret = useRef<number | null>(null);

  const trigger = mentionTrigger(value, caret);
  const open = focused && trigger !== null && trigger.start !== dismissed;
  const prefix = (trigger?.prefix ?? "").toLowerCase();
  const debounced = useDebounced(prefix, 150);
  const users = useQuery({
    ...userSuggestionsQuery(debounced, project),
    enabled: open,
    placeholderData: keepPreviousData,
  });
  // Die Liste folgt dem Getippten sofort, die Anfrage mit Verzug: Bis sie antwortet, passt die alte Liste zu `prefix`.
  const options = open ? (users.data ?? []).filter(matches(prefix)).slice(0, MAX_OPTIONS) : [];
  const expanded = options.length > 0;
  const current = Math.min(active, options.length - 1);

  // Nach dem Einfügen steht der Cursor hinter der Erwähnung; das Feld kennt den neuen Text erst jetzt.
  // biome-ignore lint/correctness/useExhaustiveDependencies: läuft nach jeder Änderung des Textes (`value`), ohne ihn zu lesen
  useLayoutEffect(() => {
    if (nextCaret.current === null || !textareaRef.current) return;
    textareaRef.current.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = null;
  }, [value, textareaRef]);

  function choose(user: UserRef) {
    if (!trigger) return;
    const end = textareaRef.current?.selectionStart ?? caret;
    const inserted = insertMention(value, trigger, end, user.handle);
    nextCaret.current = inserted.caret;
    setCaret(inserted.caret);
    onChange(inserted.text);
    textareaRef.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Während einer IME-Eingabe gehören Enter und Pfeile der Eingabemethode.
    if (event.nativeEvent.isComposing) return;
    if (expanded) {
      const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      if (step !== 0) {
        event.preventDefault();
        setActive((current + step + options.length) % options.length);
        return;
      }
      const chosen = options[current];
      if (chosen && (event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
        event.preventDefault();
        choose(chosen);
        return;
      }
    }
    if (event.key === "Escape") {
      // Ohne sichtbare Liste (keine Treffer) gilt Esc dem Editor.
      if (expanded && trigger) {
        event.preventDefault();
        setDismissed(trigger.start);
      } else {
        onEscape?.();
      }
    } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      onSubmit?.();
    }
  }

  return (
    <div className="relative grid">
      <Textarea
        {...props}
        ref={textareaRef}
        // Ein mehrzeiliges Feld mit Vorschlagsliste gibt es nur als ARIA-Combobox.
        role="combobox"
        value={value}
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-activedescendant={expanded ? `${listId}-${current}` : undefined}
        onChange={(event) => {
          setCaret(event.target.selectionStart);
          setActive(0);
          onChange(event.target.value);
        }}
        // Pfeiltasten und Klicks bewegen den Cursor, ohne den Text zu ändern.
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        onFocus={(event) => {
          setFocused(true);
          setCaret(event.currentTarget.selectionStart);
          props.onFocus?.(event);
        }}
        onBlur={(event) => {
          setFocused(false);
          props.onBlur?.(event);
        }}
        onKeyDown={onKeyDown}
      />
      <div
        id={listId}
        role="listbox"
        aria-label={t("comments.mentions.label")}
        hidden={!expanded}
        className="absolute top-full right-0 left-0 z-20 mt-1 max-h-56 overflow-y-auto rounded-lg border bg-popover p-1 text-popover-foreground text-sm shadow-md"
      >
        {options.map((user, index) => {
          const Icon = user.kind === "agent" ? BotIcon : UserIcon;
          return (
            // biome-ignore lint/a11y/useKeyWithClickEvents: Tastatur über die Combobox (Pfeile, Enter); die Liste selbst nimmt keinen Fokus
            <div
              key={user.id}
              id={`${listId}-${index}`}
              role="option"
              tabIndex={-1}
              aria-selected={index === current}
              // Ein Klick soll das Feld nicht verlassen: Sonst schließt der Fokusverlust die Liste vor dem Klick.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(user)}
              className={cn(
                "flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2 py-1",
                index === current && "bg-secondary",
              )}
            >
              <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 truncate">{user.name}</span>
              <span className="min-w-0 truncate text-muted-foreground">@{user.handle}</span>
              <span className="sr-only">({t(`comments.kind.${user.kind}`)})</span>
            </div>
          );
        })}
      </div>
      <p role="status" className="sr-only">
        {expanded && t("comments.mentions.count", { count: options.length })}
      </p>
    </div>
  );
}

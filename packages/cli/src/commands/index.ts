import type { Command } from "./command.ts";
import { login } from "./login.ts";
import { whoami } from "./whoami.ts";

/** Alle Befehle. Ein neuer Befehl ist eine Datei in diesem Ordner und ein Eintrag hier. */
export const COMMANDS: readonly Command[] = [login, whoami];

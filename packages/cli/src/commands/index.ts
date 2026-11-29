import type { Command } from "./command.ts";
import { comment } from "./comment.ts";
import { feedback } from "./feedback.ts";
import { init } from "./init.ts";
import { login } from "./login.ts";
import { needed } from "./needed.ts";
import { project } from "./project.ts";
import { pull } from "./pull.ts";
import { push } from "./push.ts";
import { search } from "./search.ts";
import { set } from "./set.ts";
import { show } from "./show.ts";
import { status } from "./status.ts";
import { suggestDelete } from "./suggest-delete.ts";
import { sync } from "./sync.ts";
import { update } from "./update.ts";
import { whoami } from "./whoami.ts";

/** Alle Befehle. Ein neuer Befehl ist eine Datei in diesem Ordner und ein Eintrag hier. */
export const COMMANDS: readonly Command[] = [
  login,
  whoami,
  project,
  push,
  pull,
  init,
  sync,
  search,
  show,
  update,
  status,
  suggestDelete,
  needed,
  comment,
  feedback,
  set,
];

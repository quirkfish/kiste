import { createKisteClient } from "@kiste/api";

/** Client für die API desselben Servers. */
export const client = createKisteClient({ baseUrl: window.location.origin });

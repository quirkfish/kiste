// Zufallsgeheimnisse für Links (ADR 0017 Einladung und Reset, ADR 0019 Gast-Links): 256 Bit, gespeichert wird nur der
// SHA-256. Kein Argon2: Bei 256 Bit Zufall lohnt kein langsamer Hash. Sessions und API-Tokens haben ihren eigenen Code
// und bleiben unberührt.
import { createHash, randomBytes } from "node:crypto";

/** `prefix` plus 32 Zufallsbytes als base64url (43 Zeichen); das Präfix darf leer sein (Gast-Links). */
export const newSecret = (prefix: string) => `${prefix}${randomBytes(32).toString("base64url")}`;

/** SHA-256 des Geheimnisses als Hex, so wie es in der Datenbank steht. */
export const hashSecret = (secret: string) => createHash("sha256").update(secret).digest("hex");

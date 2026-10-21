// Wann eine Mutation ohne Verbindung pausieren darf (#173). Der Query-Client lässt den Standard von TanStack Query stehen,
// `networkMode: "online"`: Offline pausiert eine Mutation und läuft nach der Verbindung nach. Die Oberfläche zeigt das
// Pausieren nicht an (`isPaused`); sie bliebe in „läuft“ hängen, und die Anfrage ginge später unbemerkt raus.

/**
 * Für Mutationen, die offline nie pausieren dürfen: Sie schicken ihre Anfrage sofort, scheitern ohne Verbindung mit der
 * Meldung `errors.network`, und nach der Verbindung holt nichts sie nach. Das gilt für
 *
 * - (a) Entscheidungen über Inhalt und Status: Freigeben, Verwerfen, Übernehmen, den Ausgang eines Laufs festhalten oder
 *   zurücknehmen. Wer entscheidet, soll wissen, ob es angekommen ist, und eine Entscheidung soll nicht Minuten später
 *   ankommen, wenn die Lage eine andere ist.
 * - (b) Mutationen, deren Antwort ein Geheimnis trägt: Token, Einladungs-, Reset- und Gast-Link. Ein pausiertes Anlegen
 *   schickte seine Anfrage erst, wenn der Dialog längst zu ist; das Geheimnis in der Antwort ginge verloren, gültig wäre es
 *   trotzdem.
 * - (c) Aktionen aus einem Dialog mit Bestätigung, die sonst nach dem Schließen liefen: Tokens widerrufen, Agenten anlegen,
 *   ändern, aktivieren und deaktivieren. Ein abgebrochener Dialog darf nichts mehr auslösen.
 *
 * Pausieren dürfen Mutationen, die man nebenbei abschickt und die in ihrer Reihenfolge ankommen sollen: das Markieren von
 * Kandidaten. Die Ansicht zeigt die Markierungen, die noch unterwegs sind, schon an; nach der Verbindung gehen sie in der
 * gedrückten Reihenfolge raus.
 *
 * Gebrauch: `useMutation({ ...NEVER_PAUSE, mutationFn })`. Neue Mutationen der Gruppen (a) bis (c) nehmen diese Konstante,
 * nicht `networkMode` selbst.
 */
export const NEVER_PAUSE = { networkMode: "always" } as const;

/* What a thread is called. No imports: the export reads it in the CLI too. */

/** The name or title a thread goes by, null where only its opening line names it. The assistant's title comes only when the owner
 *  gave no name, and name is then the agents' topic: the order of the server's label, which ends in that opening line. A channel and
 *  a general thread hold many conversations: the server's label says whose they are. */
export const givenName = (t) => (t && (t.title || t.name || ((t.direct || t.general) && t.label))) || null;
/** What an answer says beside the name. Each is set, so what is gone is gone here too. */
export const titleFacts = (r) => ({ title: r.title, titleBy: r.titleBy, theme: r.theme, undo: r.undo, general: r.general, label: r.label, part: r.part });

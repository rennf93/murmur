// The names a text addresses with @. Whether one is a session or a group is the
// broker's to say: a tag of a name nobody has stays text.

// Fenced blocks first (one nobody closed runs to the end), then inline spans.
const CODE_RE = /(`{3,}|~{3,})[\s\S]*?(?:\1|$)|(`+)[\s\S]*?[^`]\2(?!`)/g;

// A line that starts with > is a quote, and who quotes addresses nobody.
const QUOTE_RE = /^ {0,3}>.*$/gm;

// Not after a letter, digit, /, . or @ (mail addresses, paths), not before / (package names).
const TAG_RE = /(?<![\p{L}\p{N}_/.@])@([a-z0-9][a-z0-9-]{0,47})(?![\p{L}\p{N}_/-])/giu;

export function tagsIn(body: string): string[] {
  return [...new Set([...body.replace(QUOTE_RE, '').replace(CODE_RE, ' ').matchAll(TAG_RE)].map((m) => (m[1] as string).toLowerCase()))];
}

// What looks like a key, token or password: one list, for what is never sent and for what is shown as [hidden].
// A first group is what leads up to it and stays. The tests keep every pattern linear.

const WORD = '(?:key|token|passw(?:or)?d|passwd|pwd|secret|bearer|cookie|credential)';
// Also pass as a whole part of a name (DB_PASS, not compass). In prose it is only a word, so beside a long run it counts with a joint.
const ASSIGNED = '(?:' + WORD + '|(?<![a-z])pass(?![a-z]))';

export const KEYS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*/g,
  // After a prefix at least one digit or capital, or it is a name such as sk-learn-fork or npm_config_registry.
  /\b(?:sk|pk|rk)[-_](?=[a-z_-]{0,80}[A-Z0-9])[A-Za-z0-9_-]{8,}/g,
  /\b(?:gh[opsur]_|github_pat_|xox[abposr]-|AIza|AKIA|ASIA)(?=[a-z_-]{0,80}[A-Z0-9])[A-Za-z0-9_-]{10,}/g,
  /\b(?:glpat-|npm_|hf_|pypi-|dckr_pat_|do[op]_v1_|SG\.|tskey-|xox[a-z]-|AGE-SECRET-KEY-|shp(?:at|ss|ca)_)(?=[a-z_.-]{0,80}[A-Z0-9])[\w.-]{12,}/g,
  /\b\d{8,10}:[\w-]{30,}/g,
  /(?<![\w-])eyJ[\w-]{4,}\.[\w-]{4,}(?:\.[\w-]*)?/g,
  /(\bbearer\s+)[\w.~+/=-]{8,}/gi,
  // A login in base64; the digit or = keeps the words after basic.
  /(\b[Bb]asic\s+)(?=[A-Za-z+/]{0,200}[0-9=])[A-Za-z0-9+/]{12,}={0,2}/g,
  /((?:^|\s)(?:-u|--user)\s+["']?[^\s:"']+:)[^\s"']{6,}/g,
  new RegExp('(' + ASSIGNED + `["']?\\s*[:=]\\s*["']?)[^\\s"'\`,}][^\\s"'\`]{4,}[^\\s"'\`,}]`, 'gi'),
  /(\bpassw(?:or)?d\s+(?:is|was)\s+)(?=\S*[\d\W])\S{6,}/gi,
  // The password inside an address.
  /(:\/\/[^\s/:@]*:)[^\s/?#]+(?=@)/g,
  // A long word of small and large letters and digits, outside a path.
  /(?<![\w/-])(?=\w*\d)(?=\w*[a-z])(?=\w*[A-Z])\w{20,}/g,
];

const NEAR = new RegExp('(?:' + WORD + '|[_-]pass(?![a-z]))', 'i');

// As a person reads it: colour codes out, and what a string or an address escapes put back. Only to be tested.
const readable = (text: string): string => text
  .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
  .replace(/\\([nt"\\])/g, (_, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : c))
  .replace(/%3D/gi, '=')
  .replace(/%3A/gi, ':');

// Whether a text looks like it holds one. False alarms keep the plain first line.
export function secret(said: string): boolean {
  const text = readable(said);
  if (text.includes('PRIVATE KEY') || KEYS.some((key) => text.search(key) >= 0)) {
    return true;
  }
  return [...text.matchAll(/[A-Za-z0-9+/_=-]{16,}/g)].some((m) =>
    /\d/.test(m[0]) && /[A-Za-z]/.test(m[0]) && NEAR.test(text.slice(Math.max(0, m.index - 60), m.index + m[0].length + 60)));
}

// Lines looked at together when the one is searched for, and how many before them count too.
const WINDOW = 500;
const BEFORE = 3;

// Which line of a long text looks like one, without the line itself. Block by block, then by halving, so that
// what spans lines counts too and a long text is read only about twice.
export function keyIn(text: string): string | null {
  if (!secret(text)) {
    return null;
  }
  const lines = text.split('\n');
  let from = 0;
  let found = lines.length;
  for (let start = 0; start < lines.length; start += WINDOW) {
    const begin = Math.max(0, start - BEFORE);
    if (secret(lines.slice(begin, start + WINDOW).join('\n'))) {
      from = begin;
      found = Math.min(lines.length, start + WINDOW);
      break;
    }
  }
  let clean = from;
  while (found - clean > 1) {
    const middle = (clean + found) >> 1;
    if (secret(lines.slice(from, middle).join('\n'))) {
      found = middle;
    } else {
      clean = middle;
    }
  }
  return 'line ' + String(found) + ' looks like ' + (lines[found - 1]!.includes('PRIVATE KEY') ? 'a private key' : 'a key, token or password');
}

const BEGIN = /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/;
const END = /-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/;
// A line that stops where its value would come.
const LEADS_UP = new RegExp(ASSIGNED + `\\w*["']?\\s*(?:[:=]|is)?\\s*["']?$`, 'i');
// One unbroken run of key characters, as the rest of a wrapped key is.
const RUN = /^\s*[A-Za-z0-9+/_=.-]{8,}\s*$/;

function endsInKey(line: string): boolean {
  const text = readable(line).trimEnd();
  return KEYS.some((key) => [...text.matchAll(key)].some((m) => m.index + m[0].length === text.length));
}

// The text without the lines that look like one. A private key block goes whole, to the end when it is never closed,
// and with everything above it when its beginning is missing.
export function withoutKeys(text: string): string {
  let kept: string[] = [];
  let inBlock = false;
  let cut = false;
  let above = '';
  for (const line of text.split('\n')) {
    const seen = readable(line);
    const before = above;
    if (line.trim() !== '') above = seen;
    if (inBlock || BEGIN.test(seen)) {
      inBlock = !END.test(seen);
      cut = false;
      continue;
    }
    if (END.test(seen)) {
      kept = [];
      cut = false;
      continue;
    }
    if (cut && RUN.test(line)) continue;
    // A word on one line can stand for the value on the next, also when its own line is gone already.
    const lead = secret(before) ? (LEADS_UP.exec(before.trimEnd())?.[0] ?? '') : before;
    // Or a narrow window broke a key right after its beginning, too early to tell by the first piece.
    const rest = RUN.test(line) && secret((/\S+$/.exec(before.trimEnd())?.[0] ?? '') + line.trim());
    const drop = secret(line) || rest || (line.trim() !== '' && lead !== '' && secret(lead + '\n' + line));
    cut = drop && endsInKey(line);
    if (!drop) kept.push(line);
  }
  return kept.join('\n');
}

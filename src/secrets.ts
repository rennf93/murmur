// What looks like a key, token or password: one list, for what is never sent and for what is shown as [hidden].
// A first group is what leads up to it and stays. The tests keep every pattern linear.

const WORD = '(?:key|token|passw(?:or)?d|passwd|secret|bearer|cookie|credential)';

export const KEYS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*/g,
  /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{8,}/g,
  /\b(?:gh[opsur]_|github_pat_|xox[abposr]-|AIza|AKIA|ASIA)[A-Za-z0-9_-]{10,}/g,
  /\b(?:glpat-|npm_|hf_|pypi-|dckr_pat_|do[op]_v1_|SG\.|tskey-|xox[a-z]-|AGE-SECRET-KEY-|shp(?:at|ss|ca)_)[\w.-]{12,}/g,
  /\b\d{8,10}:[\w-]{30,}/g,
  /(?<![\w-])eyJ[\w-]{4,}\.[\w-]{4,}(?:\.[\w-]*)?/g,
  /(\bbearer\s+)[\w.~+/=-]{8,}/gi,
  new RegExp('(' + WORD + `["']?\\s*[:=]\\s*["']?)[^\\s"'\`,}][^\\s"'\`]{4,}[^\\s"'\`,}]`, 'gi'),
  /(\bpassw(?:or)?d\s+(?:is|was)\s+)(?=\S*[\d\W])\S{6,}/gi,
  // The password inside an address.
  /(:\/\/[^\s/:@]*:)[^\s/?#]+(?=@)/g,
  // A long word of small and large letters and digits, outside a path.
  /(?<![\w/-])(?=\w*\d)(?=\w*[a-z])(?=\w*[A-Z])\w{20,}/g,
];

const NEAR = new RegExp(WORD, 'i');

// Whether a text looks like it holds one. False alarms keep the plain first line.
export function secret(text: string): boolean {
  if (text.includes('PRIVATE KEY') || KEYS.some((key) => text.search(key) >= 0)) {
    return true;
  }
  return [...text.matchAll(/[A-Za-z0-9+/_=-]{16,}/g)].some((m) =>
    /\d/.test(m[0]) && /[A-Za-z]/.test(m[0]) && NEAR.test(text.slice(Math.max(0, m.index - 60), m.index + m[0].length + 60)));
}

const BEGIN = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const END = /-----END [A-Z ]*PRIVATE KEY-----/;

// The text without the lines that look like one; a private key block goes whole, to the end when it is never closed.
export function withoutKeys(text: string): string {
  let inBlock = false;
  let before = '';
  return text.split('\n').filter((line) => {
    const above = before;
    before = line;
    if (inBlock || BEGIN.test(line)) {
      inBlock = !END.test(line);
      return false;
    }
    // A word on one line can stand for the value on the next.
    return !secret(line) && (secret(above) || !secret(above + '\n' + line));
  }).join('\n');
}

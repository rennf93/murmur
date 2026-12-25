import { describe, expect, it } from 'vitest';
import { hideKeys, oneLine } from '../src/models.js';
import { secret, withoutKeys } from '../src/secrets.js';

// Invented keys, each put together from two parts: a scanner reads this repository.
const r = (n: number, a = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'): string => Array.from({ length: n }, (_, i) => a[(i * 37 + 11) % a.length]).join('');

describe('one list of what looks like a key', () => {
  it.each<[string, string, string]>([
    ['OpenAI', 'sk-' + 'proj-', r(40)],
    ['Anthropic', 'sk-' + 'ant-api03-', r(40)],
    ['GitHub', 'gh' + 'p_', r(36)],
    ['GitHub OAuth', 'gh' + 'o_', r(36)],
    ['GitHub fine-grained', 'github_' + 'pat_', r(50)],
    ['GitLab', 'gl' + 'pat-', r(20)],
    ['npm', 'np' + 'm_', r(36)],
    ['Hugging Face', 'h' + 'f_', r(34)],
    ['PyPI', 'py' + 'pi-', r(60)],
    ['a Slack bot', 'xo' + 'xb-', '1234567890-' + r(24)],
    ['a Slack session', 'xo' + 'xs-', '1234567890-' + r(24)],
    ['AWS', 'AK' + 'IA', r(16, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567')],
    ['Google', 'AI' + 'za', r(35)],
    ['Stripe', 'sk_' + 'live_', r(24)],
    ['restricted Stripe', 'rk_' + 'live_', r(24)],
    ['a web token', 'ey' + 'J', r(20) + '.eyJ' + r(30) + '.' + r(30)],
    ['a private key', '-----BEGIN OPENSSH ', 'PRIVATE KEY-----'],
    ['an address with a password', 'postgres://app:', 'hunter2secret@db.example.com'],
    ['Telegram', '1234567890', ':' + r(35)],
    ['Tailscale', 'ts' + 'key-auth-', r(30)],
    ['age', 'AGE-SECRET-' + 'KEY-1', r(50, 'QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L')],
    ['a bearer header', 'Authorization: Bea', 'rer ' + r(30)],
    ['a password after a colon', 'pass', 'word: Tr0ub4dor&3'],
    ['a password in words', 'the password ', 'is Tr0ub4dor&3'],
    ['a variable', 'API_TO', 'KEN=' + r(20)],
    ['Discord', r(24) + '.', r(6) + '.' + r(27)],
    ['Docker', 'dckr_' + 'pat_', r(27)],
    ['DigitalOcean', 'dop_' + 'v1_', r(64, '0123456789abcdef')],
    ['SendGrid', 'S' + 'G.', r(22) + '.' + r(43)],
    ['Shopify', 'shp' + 'at_', r(32)],
  ])('holds %s: not sent, and hidden', (_kind, start, rest) => {
    const text = 'Use ' + start + rest + ' for the deploy and tell me.';
    expect(secret(text)).toBe(true);
    for (const shown of [hideKeys(text), oneLine(text)]) {
      expect(shown).toContain('[hidden]');
      // Of an address, the host stays.
      expect(shown).not.toContain(rest.split('@')[0]!.slice(-12));
    }
  });

  it('leaves what only names a thing, a path or a hash', () => {
    const text = 'Ada changed src/UserAuth2Controller.ts in 4f2a9c1b0d';
    expect([secret(text), hideKeys(text)]).toEqual([false, text]);
  });

  it('takes no noticeable time on 180,000 characters of near-matches', () => {
    const near = ['a1B', 'a-', 'eyJ-', 'xoxb-', 'password is ', '1234567890:', '://a:', 'key ', 'token = ', '-----BEGIN ', 'sk-', ' '];
    const from = performance.now();
    for (const part of near) {
      const text = part.repeat(Math.ceil(180_000 / part.length));
      secret(text);
      hideKeys(text);
      oneLine(text);
    }
    expect(performance.now() - from).toBeLessThan(900);
  });
});

describe('the lines that are sent', () => {
  it.each<[string, string[], string[]]>([
    ['a line with a key', ['one', 'token=abcdef123456', 'two'], ['one', 'two']],
    ['a value under its word', ['the deploy token', 'q8w7e6r5t4y3u2i1o0', 'two'], ['the deploy token', 'two']],
    ['a private key block, whole', ['one', '-----BEGIN RSA PRIVATE ' + 'KEY-----', 'MIIabc', '-----END RSA PRIVATE ' + 'KEY-----', 'two'], ['one', 'two']],
    ['a block never closed, to the end', ['one', '-----BEGIN PRIVATE ' + 'KEY-----', 'MIIabc', 'two'], ['one']],
    ['a block on one line, alone', ['-----BEGIN PRIVATE ' + 'KEY----- MIIabc -----END PRIVATE ' + 'KEY-----', 'two'], ['two']],
  ])('leave out %s', (_what, lines, kept) => {
    expect(withoutKeys(lines.join('\n'))).toBe(kept.join('\n'));
  });
});

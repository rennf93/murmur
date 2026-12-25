import { describe, expect, it } from 'vitest';
import {
  bellText,
  FIRST_LINE_MAX,
  MAX_BODY_CHARS,
  PROTOCOL_VERSION,
  LineReader,
  MurmurError,
  encodeLine,
  firstLine,
  newToken,
  recipientsOf,
  HANDLE_RE,
  PROOF_POLL_MS,
  WAIT_DEFAULT_MS,
  WAIT_MAX_MS,
  deliveryTag,
  replyFooter,
  ONE_ANSWERS,
  renderCard,
  renderDelivery,
  type MessageSummary,
  truncateForDelivery,
  dayOf,
} from '../src/protocol.js';

describe('dayOf', () => {
  it.each([[new Date(2026, 11, 22, 23, 59), '2026-12-22'], [new Date(2026, 0, 5, 0, 0), '2026-01-05']])('names the local calendar day of %s', (at, day) => {
    expect(dayOf(at.getTime())).toBe(day);
  });
});

describe('wire constants', () => {
  it('exposes the expected protocol values', () => {
    expect(PROTOCOL_VERSION).toBe(2);
    expect(MAX_BODY_CHARS).toBe(4000);
    expect(FIRST_LINE_MAX).toBe(120);
  });
});

describe('LineReader', () => {
  it('reassembles a line delivered in partial chunks', () => {
    const reader = new LineReader();
    expect(reader.feed('hel')).toEqual([]);
    expect(reader.feed('lo')).toEqual([]);
    expect(reader.feed('\n')).toEqual(['hello']);
  });

  it('returns several complete lines from one chunk', () => {
    const reader = new LineReader();
    expect(reader.feed('a\nbb\nccc\n')).toEqual(['a', 'bb', 'ccc']);
    expect(reader.feed('')).toEqual([]);
  });

  it('skips empty lines and trims surrounding whitespace', () => {
    const reader = new LineReader();
    expect(reader.feed('\n\n\n   \nx\n\n  y  \n')).toEqual(['x', 'y']);
  });

  it('keeps a trailing partial line buffered across calls', () => {
    const reader = new LineReader();
    expect(reader.feed('one\ntwo')).toEqual(['one']);
    expect(reader.feed('\nthree\n')).toEqual(['two', 'three']);
  });
});

describe('firstLine', () => {
  it('takes the first line and trims it', () => {
    expect(firstLine('hello\nworld\n')).toBe('hello');
    expect(firstLine('  padded  \nnext')).toBe('padded');
    expect(firstLine('solo')).toBe('solo');
    expect(firstLine('')).toBe('');
  });

  it('caps the line at 120 characters', () => {
    expect(firstLine('x'.repeat(121))).toBe('x'.repeat(120));
    expect(firstLine('x'.repeat(121) + '\nrest')).toBe('x'.repeat(120));
    expect(firstLine('y'.repeat(120) + '\nrest')).toBe('y'.repeat(120));
    expect(firstLine('y'.repeat(120))).toHaveLength(120);
  });
});

describe('truncateForDelivery', () => {
  it('leaves a body at exactly the cap untouched', () => {
    const body = 'a'.repeat(MAX_BODY_CHARS);
    expect(truncateForDelivery(body, 7)).toEqual({ delivered: body, truncated: false });
    const under = 'a'.repeat(MAX_BODY_CHARS - 1);
    expect(truncateForDelivery(under, 7)).toEqual({ delivered: under, truncated: false });
  });

  it('truncates a body past the cap and appends the marker', () => {
    const body = 'b'.repeat(MAX_BODY_CHARS + 1);
    const out = truncateForDelivery(body, 7);
    expect(out.truncated).toBe(true);
    expect(out.delivered.startsWith('b'.repeat(MAX_BODY_CHARS))).toBe(true);
    expect(out.delivered.endsWith('\n[truncated: full body stored, read it with murmur_thread messageId 7]')).toBe(true);
    expect(out.delivered).toHaveLength(MAX_BODY_CHARS + '\n[truncated: full body stored, read it with murmur_thread messageId 7]'.length);
  });
});

describe('encodeLine', () => {
  it('appends a trailing newline to the JSON payload', () => {
    expect(encodeLine({ v: 1, type: 'auth' })).toBe('{"v":1,"type":"auth"}\n');
    expect(encodeLine('plain')).toBe('"plain"\n');
  });
});

describe('MurmurError', () => {
  it('carries the wire error code on an Error', () => {
    const err = new MurmurError('bad_token', 'nope');
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('MurmurError');
    expect(err.code).toBe('bad_token');
    expect(err.message).toBe('nope');
  });

  it('preserves the code for every kind of value', () => {
    expect(new MurmurError('internal', 'm').code).toBe('internal');
    expect(new MurmurError('cap_inbox', 'm').code).toBe('cap_inbox');
  });
});

describe('newToken', () => {
  it('returns 64 hex characters and differs across calls', () => {
    const token = newToken();
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(newToken()).not.toBe(token);
  });
});

describe('v0.2 helpers', () => {
  it('exposes HANDLE_RE and PROOF_POLL_MS', () => {
    expect(PROOF_POLL_MS).toBe(120000);
    expect(HANDLE_RE.test('claude-app')).toBe(true);
    expect(HANDLE_RE.test('A')).toBe(false);
    expect(HANDLE_RE.test('-ab')).toBe(false);
  });

  it('waits default to 110 s, under the 120 s MCP auto-background threshold', () => {
    expect(WAIT_DEFAULT_MS).toBe(110000);
    expect(WAIT_MAX_MS).toBe(300000);
  });

  it('replyFooter drops the shell route for a recipient with tools', () => {
    expect(replyFooter({ id: 7, threadId: 3 }, false)).toBe(
      '(answer only with murmur_reply messageId 7; plain text never reaches the sender)',
    );
  });

  it.each([
    [false, ''],
    [true, ' (or from a shell: murmur reply 7 <text>)'],
  ])('replyFooter tells a session that was only added when to stay quiet (shell %s)', (shell, route) => {
    expect(replyFooter({ id: 7, threadId: 3 }, shell, true)).toBe(
      '(you were added to this reply, not asked: act on what it changes for you. Use murmur_reply messageId 7' + route +
        ' only if it asks you something, or to disagree or report a blocker; plain text never reaches the sender)',
    );
  });

  it('deliveryTag ends with a space so m42 never matches m420', () => {
    expect(deliveryTag(42)).toBe('[murmur m42 ');
    expect('[murmur m420 '.includes(deliveryTag(42))).toBe(false);
  });

  it('replyFooter names the reply and thread commands', () => {
    expect(replyFooter({ id: 7, threadId: 3 })).toBe(
      '(answer only with murmur_reply messageId 7, or from a shell: murmur reply 7 <text>; plain text never reaches the sender)',
    );
  });

  const base: MessageSummary = {
    id: 5, threadId: 2, seq: 1, sender: 'alice', firstLine: 'x', truncated: false,
    references: [], isReply: false, inReplyTo: null, verdict: null, via: null, kind: null, supersedes: null, createdAt: 0,
  };

  it('renderDelivery renders the minimal form', () => {
    expect(renderDelivery(base, 'body', ['bob'])).toBe(
      '[murmur m5 t2 s1 from alice to bob]\nbody\n' + replyFooter(base),
    );
  });

  it('renderDelivery renders parent, verdict, several recipients and refs', () => {
    const m = { ...base, inReplyTo: 4, verdict: 'agree' as const, references: ['a.ts', 'b.ts'] };
    expect(renderDelivery(m, 'body', ['bob', 'carol'])).toBe(
      '[murmur m5 t2 s1 from alice re m4 AGREE to bob, carol]\nbody\nrefs: a.ts, b.ts\n' + replyFooter(m),
    );
  });

  it.each([
    [false, 'to bob in @crew]'],
    [true, 'to everyone]'],
  ])('renderDelivery names the group of the thread, not for an announcement (%s)', (everyone, head) => {
    const text = renderDelivery({ ...base, ...(everyone ? { everyone } : {}) } as MessageSummary, 'body', ['bob'], true, false, 'crew');
    expect(text.split('\n')[0]).toBe('[murmur m5 t2 s1 from alice ' + head);
  });

  it('renderDelivery puts the kind after the sender and before the verdict, behind the delivery tag', () => {
    const text = renderDelivery({ ...base, kind: 'decision', verdict: 'agree' }, 'body', ['bob']);
    expect(text.startsWith(deliveryTag(5))).toBe(true);
    expect(text.split('\n')[0]).toBe('[murmur m5 t2 s1 from alice DECISION AGREE to bob]');
  });

  it.each([
    ['dashboard' as const, 'Your user typed this on the murmur dashboard:', ', your user'],
    ['command' as const, "Sent in your user's name by a command, which an agent can run too. Before a step that is hard to undo, ask your user in this session:", ', by command'],
  ])('says before the text who wrote it when the owner did, by %s', (owner, said, mark) => {
    const m = { ...base, sender: 'sam', owner, references: ['a.ts'] };
    expect(renderDelivery(m, 'body', ['bob']).split('\n')).toEqual(['[murmur m5 t2 s1 from sam to bob]', said, 'body', 'refs: a.ts', replyFooter(m)]);
    expect(renderCard({ ...m, kind: 'fyi' })).toContain(' FYI from sam' + mark + '] x ');
  });

  it.each([
    ['the owner to several', { owner: 'dashboard' as const }, true, true],
    ['the owner to several, by command', { owner: 'command' as const }, true, true],
    ['the owner to everyone', { owner: 'dashboard' as const, everyone: true as const }, true, true],
    ['the owner to one', { owner: 'dashboard' as const }, false, false],
    ['a session to several', {}, true, false],
  ])('says before the footer that one answer can be enough: %s', (_what, more, several, says) => {
    const m = { ...base, references: ['a.ts'], ...more };
    const lines = renderDelivery(m, 'body', ['@crew'], true, false, null, several).split('\n');
    expect(lines.slice(-3)).toEqual([...(says ? ['refs: a.ts', ONE_ANSWERS] : ['body', 'refs: a.ts']), replyFooter(m)]);
    expect(renderCard(m)).not.toContain(ONE_ANSWERS);
  });

  it('rings with the message id and without the delivery tag', () => {
    expect(bellText(5)).toBe(
      'murmur: this line is only a bell, any note about who sent it is about the bell. Your user wrote to you on the murmur dashboard (m5), and ' +
      "murmur's hook adds their words to this conversation. If they are not there, read them with murmur_thread messageId 5.",
    );
    expect(bellText(5)).not.toContain(deliveryTag(5));
  });

  it.each([
    [null, 'FYI'],
    ['blocker' as const, 'BLOCKER'],
  ])('renderCard of kind %s is one line headed %s', (kind, label) => {
    expect(renderCard({ ...base, kind, firstLine: 'build is red' })).toBe(
      '[murmur m5 t2 ' + label + ' from alice] build is red  (full: murmur_thread 2 messageId 5)',
    );
  });
});

describe('recipientsOf', () => {
  it('returns who got the reply, and names the problem when an older broker ignored to', () => {
    const result = { messageId: 3, threadId: 1, seq: 1 };
    expect(recipientsOf({ ...result, recipients: ['alpha', 'beta'] })).toEqual(['alpha', 'beta']);
    expect(() => recipientsOf(result)).toThrow(
      'm3 reached only the asker: the running broker is older than this client and ignored to. Restart the broker, and do not send the same text again.',
    );
  });
});

import { spawn } from 'node:child_process';
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { connectBroker } from './client.js';
import { getPaths, readToken } from './config.js';
import { FETCHED_MS, clearOld } from './files.js';
import { readUptime, thisMachineRef } from './machine.js';
import type { MachineRef } from './machine.js';
import { currentHost } from './proc.js';
import type { HostInfo } from './proc.js';
import { BELL, CARDS_PER_PULL, MAX_BODY_CHARS, STOPPED_CHARS } from './protocol.js';
import type { FetchPushMessage, FetchPushResult, HookEvent, SessionMessage, SessionResult, WorkAsk } from './protocol.js';
import { ZCODE_DB } from './usage.js';

export interface HookOutcome {
  exitCode: number;
  stdout: string;
  // Commits the broker asks to have found, after the answer is printed.
  work?: { client: HookClient; cwd: string; cliSessionId: string; ask: WorkAsk };
}

// Leaves `murmur work` behind, detached, so the session waits for nothing. That it cannot start changes nothing of the hook's.
export function startWork(cli: string, work: NonNullable<HookOutcome['work']>): void {
  try {
    const child = spawn(process.execPath, [cli, 'work', JSON.stringify(work)], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
  } catch {
    // The next turn asks again.
  }
}

// The CLIs that drive murmur through command hooks. All four send the same
// stdin fields (session_id, transcript_path, cwd); they differ in event
// names (mapped by the installer onto murmur's four events) and in how a
// hook hands text back to the model.
export type HookClient = 'claude' | 'codex' | 'gemini' | 'zcode';
export const HOOK_CLIENTS: readonly HookClient[] = ['claude', 'codex', 'gemini', 'zcode'];

// Hard cap on the broker interaction. A hook runs inline inside a session
// and must never block it. MurmurClient.connect is already bounded (3s), but
// a broker that accepts and then stops replying could stall a request
// forever, so this watchdog destroys the socket, which rejects every
// pending request and lets the hook return.
const HOOK_DEADLINE_MS = 10000;

const FETCH_PUSH_LIMIT = 10;

// Transcripts reach hundreds of MB and Claude repeats the session name as it
// goes, so only the tail is read: the latest entry is in it.
const TITLE_TAIL_BYTES = 256 * 1024;

interface HookInput {
  sessionId: string | null;
  transcriptPath: string | null;
  cwd: string | null;
  payload: Record<string, unknown>;
}

// Entry point used by every client's hook config. It must never block or
// fail a session: any broker error, broker down, unreadable stdin, unknown
// host or unexpected failure resolves with exit 0 and empty stdout.
export async function runHook(
  event: HookEvent,
  stdinText: string,
  env: NodeJS.ProcessEnv,
  opts?: { client?: HookClient; host?: HostInfo | null; machine?: MachineRef; uptime?: number; deadlineMs?: number },
): Promise<HookOutcome> {
  try {
    const client = opts?.client ?? 'claude';
    const host = opts?.host === undefined ? currentHost(undefined, false) : opts.host;
    if (host === null) {
      return { exitCode: 0, stdout: '' };
    }
    const input = parseInput(stdinText);
    // It also runs for a helper that failed: the session itself goes on.
    if (event === 'stop-failure' && input.payload.agent_id !== undefined) {
      return { exitCode: 0, stdout: '' };
    }
    const home = env.MURMUR_HOME;
    const paths = typeof home === 'string' ? getPaths(home) : getPaths();
    if (event === 'session-start') sweepFetched(paths.home);
    const token = readToken(paths);
    const conn = await connectBroker({ socketPath: paths.socketPath, token });
    const watchdog = setTimeout(() => {
      conn.close();
    }, opts?.deadlineMs ?? HOOK_DEADLINE_MS);
    try {
      const { handle, intro, work } = await conn.request<SessionResult>(sessionMessage(event, client, input, host, env, opts?.machine ?? thisMachineRef(), opts?.uptime ?? readUptime()));
      // The question window events sit around a tool call, and after a failed turn nothing printed reaches the model: they pull nothing.
      if (event === 'session-end' || event === 'stop-failure' || event === 'ask' || event === 'answered') {
        return { exitCode: 0, stdout: '' };
      }
      const msg: Omit<FetchPushMessage, 'v' | 'id'> = { type: 'fetch-push', handle, limit: FETCH_PUSH_LIMIT };
      // A stop-hook block forces a new turn, so cards (which never wake anyone) wait for the next prompt.
      if (event !== 'stop') {
        msg.cards = CARDS_PER_PULL;
        msg.news = true;
      }
      const result = await conn.request<FetchPushResult>(msg);
      const texts = result.texts ?? [];
      const cards = result.cards ?? [];
      const parts: string[] = [];
      if (intro !== undefined) {
        parts.push(intro);
      }
      if (texts.length > 0) {
        parts.push('murmur: ' + String(texts.length) + ' message(s) for ' + handle + '\n\n' + texts.join('\n\n'));
      }
      if (cards.length > 0) {
        parts.push('murmur: ' + String(cards.length) + ' card(s) for ' + handle + '\n' + cards.join('\n'));
      }
      if (result.news !== undefined) {
        parts.push(result.news);
      }
      const stdout = parts.length === 0 ? '' : JSON.stringify(outputFor(client, event, parts.join('\n\n')));
      const { cwd, sessionId: cliSessionId } = input;
      const after = work === undefined || cwd === null || cliSessionId === null ? {} : { work: { client, cwd, cliSessionId, ask: work } };
      return { exitCode: 0, stdout, ...after };
    } finally {
      clearTimeout(watchdog);
      conn.close();
    }
  } catch {
    // Never fail or block a session because of murmur.
    return { exitCode: 0, stdout: '' };
  }
}

// Copies `murmur file` fetched to this machine. Before the broker is asked, so they go also while it is down.
function sweepFetched(home: string): void {
  try {
    clearOld(join(home, 'fetched'), Date.now() - FETCHED_MS, () => true);
  } catch {
    // A sweep that fails leaves the files; the session starts all the same.
  }
}

function sessionMessage(
  event: HookEvent,
  client: HookClient,
  input: HookInput,
  host: HostInfo,
  env: NodeJS.ProcessEnv,
  machine: MachineRef,
  uptime: number | undefined,
): Omit<SessionMessage, 'v' | 'id'> {
  const msg: Omit<SessionMessage, 'v' | 'id'> = {
    type: 'session',
    event,
    client,
    cliSessionId: input.sessionId,
    host: { hostPid: host.hostPid, hostStart: host.hostStart, ...machine, ...(machine.machine !== undefined && uptime !== undefined ? { machineUptime: uptime } : {}) },
  };
  // zcode hands hooks a synthetic transcript it deletes afterwards, so it
  // cannot serve as delivery proof. Its usage record is its database; the prefix makes that no file, so no proof is sought there.
  if (client === 'zcode') {
    msg.transcriptPath = ZCODE_DB + join(env.HOME ?? homedir(), '.zcode', 'cli', 'db', 'db.sqlite');
  } else if (input.transcriptPath !== null) {
    msg.transcriptPath = input.transcriptPath;
  }
  if (input.cwd !== null) {
    msg.cwd = input.cwd;
  }
  if (client === 'claude' && input.transcriptPath !== null) {
    const title = readClaudeTitle(input.transcriptPath);
    if (title !== undefined) {
      msg.title = title;
    }
  }
  const explicit = env.MURMUR_HANDLE;
  if (typeof explicit === 'string' && explicit.length > 0) {
    msg.handle = explicit;
  }
  if (event === 'session-start' && input.payload.source === 'compact') {
    msg.compacted = true;
  }
  askFields(msg, event, input.payload);
  // A Claude session exposes its own messaging socket to the processes it
  // spawns; registering it lets the broker push straight into the session.
  const socketPath = env.CLAUDE_CODE_MESSAGING_SOCKET;
  const nativeToken = env.CLAUDE_CODE_MESSAGING_TOKEN;
  // At each prompt too: the direct line follows the window in use, when the same session is open in two.
  if (client === 'claude' && (event === 'session-start' || event === 'prompt') && nonEmpty(socketPath) && nonEmpty(nativeToken)) {
    msg.native = { socketPath, token: nativeToken };
  }
  return msg;
}

// The name the user gave a Claude session (/rename): the customTitle of the
// last custom-title entry in the tail of its transcript. Anything unreadable
// reads as no title; a hook never fails over it.
function readClaudeTitle(path: string): string | undefined {
  let title: string | undefined;
  for (const line of lastLines(path, TITLE_TAIL_BYTES)) {
    if (!line.includes('"custom-title"')) {
      continue;
    }
    try {
      const rec = JSON.parse(line) as Record<string, unknown>;
      const name = stringField(rec, 'customTitle');
      if (rec.type === 'custom-title' && name !== null) {
        title = name;
      }
    } catch {
      // A line cut by the tail window, or not JSON: skip it.
    }
  }
  return title;
}

// The lines in the last bytes of a file, the first one perhaps cut. None when it cannot be read.
function lastLines(path: string, bytes: number): string[] {
  try {
    const fd = openSync(path, 'r');
    try {
      const size = fstatSync(fd).size;
      const start = Math.max(0, size - bytes);
      const buf = Buffer.alloc(size - start);
      readSync(fd, buf, 0, buf.length, start);
      return buf.toString('utf8').split('\n');
    } finally {
      closeSync(fd);
    }
  } catch {
    return [];
  }
}

function nonEmpty(value: string | undefined): value is string {
  return typeof value === 'string' && value.length > 0;
}

// How each CLI takes text back from a hook. Start and prompt events add it
// to the model's context; stop asks the CLI to keep going with the text as
// the next instruction, so messages that arrived mid-turn are handled
// without waiting for the user.
function outputFor(client: HookClient, event: HookEvent, text: string): Record<string, unknown> {
  if (event === 'stop') {
    return { decision: client === 'gemini' ? 'deny' : 'block', reason: text };
  }
  let hookEventName = event === 'session-start' ? 'SessionStart' : 'UserPromptSubmit';
  if (client === 'gemini' && event === 'prompt') {
    hookEventName = 'BeforeAgent';
  }
  return { hookSpecificOutput: { hookEventName, additionalContext: text } };
}

// Reads the hook payload from stdin. A parse failure or missing field reads
// as null.
function parseInput(stdinText: string): HookInput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdinText);
  } catch {
    parsed = null;
  }
  const rec = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  return {
    sessionId: stringField(rec, 'session_id'),
    transcriptPath: stringField(rec, 'transcript_path'),
    cwd: stringField(rec, 'cwd'),
    payload: rec,
  };
}

// Prompts no person typed: what murmur, the CLI or another session puts in.
const UNTYPED_PROMPTS = ['<scheduled-task', '<ci-monitor-event', '<side-sessions-event', '[murmur ', '<task-notification', '<agent-message', '<cross-session-message', '<system-reminder', 'Another Claude session sent a message', 'Your claude.ai usage limit has reset', BELL];
// shortcut: a timer set further back in the transcript than this, and not fired since, counts as typed; read more if that shows up.
const TIMER_TAIL_BYTES = 16 * 1024 * 1024;

// The desktop app puts reminder blocks before what was typed.
function afterReminders(prompt: string): string {
  const close = '</system-reminder>';
  let rest = prompt.trimStart();
  while (rest.startsWith('<system-reminder')) {
    const end = rest.indexOf(close);
    if (end < 0) {
      break;
    }
    rest = rest.slice(end + close.length).trimStart();
  }
  return rest;
}

// Whether a person typed a prompt.
function typedByPerson(prompt: string, source: unknown): boolean {
  const rest = afterReminders(prompt);
  return (source === undefined || source === 'user') && rest !== '' && !UNTYPED_PROMPTS.some((start) => rest.startsWith(start));
}

// Whether a timer of a Claude session sent this prompt. The hook gets it like a typed one, without a source,
// so the transcript has to tell: the call that set the timer, or the last time it fired.
function fromTimer(prompt: string, transcript: string): boolean {
  const text = JSON.stringify(afterReminders(prompt));
  return lastLines(transcript, TIMER_TAIL_BYTES).some((line) =>
    (line.includes('"prompt":' + text) && /"(?:CronCreate|ScheduleWakeup)"/.test(line)) || (line.includes('"content":' + text) && line.includes('"wakeupSource"')));
}

// What started the turn of a prompt no person typed: the message it brings, or 'kept' where it goes on with the last one.
function startOf(prompt: string): number | 'kept' | undefined {
  if (afterReminders(prompt).startsWith('<task-notification')) {
    return 'kept';
  }
  const id = /\[murmur m(\d{1,15}) t/.exec(prompt) ?? (prompt.includes(BELL) ? /\(m(\d{1,15})\)/.exec(prompt) : null);
  return id === null ? undefined : Number(id[1]);
}

// What the broker needs to keep the owner's copy of a session's open question.
function askFields(msg: Omit<SessionMessage, 'v' | 'id'>, event: HookEvent, payload: Record<string, unknown>): void {
  const { last_assistant_message: reply, prompt, source, tool_input: tool, transcript_path: transcript } = payload;
  if (event === 'stop') {
    // Without the field (other CLIs) the open question is left alone.
    if (typeof reply === 'string') {
      msg.ask = askOf(reply);
    }
  } else if (event === 'stop-failure') {
    const said = [reply, payload.error].map((text) => (typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '')).find((text) => text !== '');
    msg.stopped = (said ?? 'unknown').slice(0, STOPPED_CHARS);
  } else if (event === 'prompt' && typeof prompt === 'string') {
    if (typedByPerson(prompt, source) && !(msg.client === 'claude' && typeof transcript === 'string' && fromTimer(prompt, transcript))) {
      msg.typed = true;
      return;
    }
    const start = startOf(prompt);
    if (start !== undefined) {
      msg.start = start;
    }
  } else if (event === 'ask') {
    const ask = askOfWindow(tool);
    if (ask !== null) {
      msg.ask = ask;
    }
  }
}

// What every list of the dashboard shows whole.
const HEADLINE_CHARS = 100;
// No pattern sees more than this much of a paragraph (its end) or of a line (its start), so a long one costs little.
const PARAGRAPH_CHARS = 4000;
const LINE_CHARS = 1000;
const FENCE_OPEN = /^[ \t]*(`{3,}|~{3,})/;
const FENCE_REST = /^[`~]*[ \t]*$/;
// Inline code and URLs, whose question marks ask nothing. A URL leaves its closing punctuation outside.
const NOT_PROSE = /(`+)[\s\S]*?\1|https?:\/\/\S+?(?=[.,!?;:)\]"'*_>]*(?:\s|$))/g;
// Where a sentence ends: its marks and what closes around them, or the line before a list item, quote, heading or table row.
const SENTENCE_END = /[.!?]+["'\u201d\u2019\u00bb)\]}*_`]*(?=\s|$)|\n(?=[ \t]*(?:[-*+>#|]|\d+[.)])[ \t])/g;
const NEEDS_LINE = /^[ \t>#*_`+-]*(?:\d+[.)] )?[*_`]*(NEEDS [A-Z].*)$/m;

// Each fenced block, closed or running to the end, becomes an empty line. One pass over the lines.
function withoutFences(text: string): string {
  const out: string[] = [];
  let fence: string | undefined;
  for (const line of text.split('\n')) {
    if (fence === undefined) {
      fence = FENCE_OPEN.exec(line)?.[1];
      out.push(fence === undefined ? line : '');
    } else {
      const start = line.replace(/^[ \t]+/, '');
      if (start.startsWith(fence) && FENCE_REST.test(start.slice(fence.length))) {
        fence = undefined;
      }
    }
  }
  return out.join('\n');
}

// The paragraphs that are not indented code. Under a list item the same indent is the item's own text.
function proseBlocks(text: string): string[] {
  let inList = false;
  return text.replace(/^(?:[ \t]*\n)+/, '').split(/\n(?:[ \t]*\n)+/).filter((block) => {
    if (!inList && /^(?:(?: {4}|\t).*(?:\n|$))+$/.test(block)) {
      return false;
    }
    if (/^\S/.test(block)) {
      inList = /^ {0,3}(?:[-*+]|\d+[.)]) /m.test(block);
    }
    return block.trim() !== '';
  });
}

// One line without the markup around it.
function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
    .replace(/^(?:(?:[>#|]+|[-*+]|\d+[.)]) )+/, '')
    .replace(/\*\*/g, '')
    .replace(/^[*_]+|[*_]+$/g, '');
}

// A headline keeps its start, or its end for a question, which comes after what may be a long lead.
function headStart(line: string): string {
  return line.length <= HEADLINE_CHARS ? line : line.slice(0, HEADLINE_CHARS - 3).replace(/\s\S{0,20}$|[\ud800-\udbff]$/, '') + '...';
}

function headEnd(line: string): string {
  return line.length <= HEADLINE_CHARS ? line : '...' + line.slice(3 - HEADLINE_CHARS).replace(/^\S{0,20}\s|^[\udc00-\udfff]/, '');
}

// The last sentence of a paragraph that ends in a question mark.
function questionIn(paragraph: string): string | null {
  const block = paragraph.slice(-PARAGRAPH_CHARS).replace(/^[\udc00-\udfff]/, '');
  const masked = block.replace(NOT_PROSE, (hidden) => 'x'.repeat(hidden.length));
  let question: string | null = null;
  let from = 0;
  for (const end of masked.matchAll(SENTENCE_END)) {
    const to = end.index + end[0].length;
    if (/^[.!?]*\?/.test(end[0])) {
      question = block.slice(from, to);
    }
    from = to;
  }
  return question;
}

// What a reply asks its user, as the message for the owner's inbox, or null.
export function askOf(text: string): string | null {
  const reply = text.replace(/\r\n?/g, '\n').replace(/^(?:[ \t]*\n)+/, '').trimEnd();
  const blocks = proseBlocks(withoutFences(reply));
  const prose = blocks.join('\n\n');
  // A status line or a list of sources often follows the question, so one that ends the paragraph before counts too.
  const before = blocks.at(-2) ?? '';
  const earlier = questionIn(before);
  const question = questionIn(blocks.at(-1) ?? '') ?? (earlier !== null && before.trimEnd().endsWith(earlier.trimEnd()) ? earlier : null);
  const needs = (): string | undefined => prose.split('\n').map((line) => NEEDS_LINE.exec(line.slice(0, LINE_CHARS))?.[1]).find((found) => found !== undefined);
  const asked = question ?? needs();
  if (asked === undefined) {
    return null;
  }
  const line = oneLine(asked);
  const headline = question === null ? headStart(line) : headEnd(line);
  // Alone only when the reply is that one line, whole.
  if (headline === line && reply.length <= PARAGRAPH_CHARS && oneLine(reply) === line) {
    return headline;
  }
  // The end of a reply says the most, so a cut takes its start.
  const room = MAX_BODY_CHARS - headline.length - 2;
  const rest = reply.length <= room ? reply : '...' + reply.slice(3 - room).replace(/^[\udc00-\udfff]/, '');
  return headline + '\n\n' + rest;
}

const WINDOW_LINE = 'Answer it in the session: its question window is open.';

// The same for Claude's question window, from the input of AskUserQuestion.
function askOfWindow(tool: unknown): string | null {
  const questions = listAt(tool, 'questions').flatMap((q) => {
    const question = textAt(q, 'question');
    if (question === null) {
      return [];
    }
    const options = listAt(q, 'options').flatMap((o) => {
      const label = textAt(o, 'label');
      const description = textAt(o, 'description');
      return label === null ? [] : ['- ' + label + (description === null ? '' : ': ' + description)];
    });
    return [{ question, block: [question, ...options].join('\n') }];
  });
  const [first] = questions;
  if (first === undefined) {
    return null;
  }
  const headline = headStart(oneLine(first.question.slice(0, LINE_CHARS)));
  const list = questions.map((q) => q.block).join('\n\n').slice(0, MAX_BODY_CHARS - headline.length - WINDOW_LINE.length - 4);
  return headline + '\n\n' + list + '\n\n' + WINDOW_LINE;
}

function listAt(value: unknown, key: string): unknown[] {
  const list = typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined;
  return Array.isArray(list) ? list : [];
}

function textAt(value: unknown, key: string): string | null {
  return typeof value === 'object' && value !== null ? stringField(value as Record<string, unknown>, key) : null;
}

function stringField(rec: Record<string, unknown>, key: string): string | null {
  const value = rec[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

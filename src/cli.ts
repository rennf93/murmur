import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { Access } from './access.js';
import { defaultHost, leadsHere, leadsToUs, whoHolds } from './address.js';
import { loginService } from './at-login.js';
import { LastingClient, MurmurClient, connectBroker, isBrokerDown, noteDroppedTopic } from './client.js';
import { ensureHome, getPaths, isRemoteHome, readToken } from './config.js';
import type { CoreEvents } from './core.js';
import type { Offer } from './entire-choose.js';
import type { Found, FoundRepo, Picked, Place } from './entire.js';
import { HOOK_CLIENTS, runHook, startWork } from './hooks.js';
import type { HookClient } from './hooks.js';
import { INSTALL_CLIENTS, installClient } from './install.js';
import type { InstallClient } from './install.js';
import { openUrl } from './open.js';
import { identityMessage, nameMessage, newOwnerHandle } from './cli-identity.js';
import { currentHost } from './proc.js';
import { thisMachine } from './machine.js';
import { FETCHED_MS, FILES_A_MESSAGE, FILE_MAX, clearOld, diskName, downloadFile, filePiece, keepFile, keyInFile, shaOf, sizeText, uploadFile } from './files.js';
import { HANDLE_RE, HANDOFF_DAYS_MAX, MurmurError, RESERVED_NAMES, recipientsOf } from './protocol.js';
import type {
  DeliveryMode,
  GroupAction,
  GroupsMessage,
  GroupsResult,
  HandoffLocal,
  HandoffMessage,
  HandoffResult,
  HookEvent,
  PruneResult,
  RegisterMessage,
  RegisterResult,
  ReplyMessage,
  ReplyResult,
  SendMessage,
  SendResult,
  StatusResult,
  ThreadInfo,
  ThreadListEntry,
  ThreadMessage,
  ThreadsMessage,
  ThreadResult,
  ThreadUpdateMessage,
} from './protocol.js';

// The murmur command line. Every subcommand is a thin driver over the broker
// protocol: parse argv, connect, request, print. runCli takes an injectable
// io pair so tests can capture output without touching real streams.

export interface CliIo {
  out?: (s: string) => void;
  err?: (s: string) => void;
  openUrl?: (url: string) => void;
}

type Sink = (s: string) => void;

const SEND_USAGE =
  'usage: murmur send <targets> <body...> [--as <handle>] [--mode <mode>] [--refs <a,b>] [--thread <id>] [--topic <name>] [--file <path>]...';
const REPLY_USAGE = 'usage: murmur reply <message id> <body...> [--as <handle>] [--verdict agree|disagree|info|choice] [--refs <a,b>] [--to <a,b>] [--file <path>]...';
const NAME_USAGE = 'usage: murmur name <handle>   (renames the agent session this runs in)';
const THREAD_USAGE = 'usage: murmur thread [<id> [--since <n>] [--full] [--message <id>]] (no id lists recent threads) | thread <id> --group <name> | thread <id> --no-group | thread <id> --remove <handle> | thread <id> --add <handle>';
const GROUPS_USAGE =
  'usage: murmur groups [list] | groups create <name> | groups add <name> <members...> | groups remove <name> <members...> | groups delete <name> | groups starters <name> owner|all | groups about <name> [--description <text>] [--note <text>]';
const DASHBOARD_USAGE = 'usage: murmur dashboard [--port <0-65535>] [--no-open] | dashboard --code | dashboard --at-login on|off';
const EXPORT_USAGE =
  'usage: murmur export thread <id> | group <name> | session <handle> | search <words> | usage | health | sessions | groups | map | all\n' +
  '              [--as html|json|csv|svg] [--out <file or folder>] [--no-paths]\n' +
  '--no-paths leaves out folders, session ids and machine names. Handles stay, and text inside messages is not changed.';
const HANDOFF_USAGE = 'usage: murmur handoff [<session> | thread <id> | group <name>] [--days <1-30>] [--out <file>]';
const SLASH_USAGE =
  '/murmur <group | handle[,more]> <message>   (sent as you, via the session you type it in; run bare like this for peers and groups)';

export async function runCli(argv: string[], io?: CliIo): Promise<number> {
  // The default io is captured at call time and touches only the real
  // process streams, so injected io replaces them completely.
  const out: Sink = io?.out ?? ((s: string) => { process.stdout.write(s); });
  const err: Sink = io?.err ?? ((s: string) => { process.stderr.write(s); });
  try {
    return await dispatch(argv, out, err, io?.openUrl ?? openUrl);
  } catch (e) {
    if (isBrokerDown(e)) {
      const home = getPaths().home;
      err(
        isRemoteHome(home)
          ? 'murmur hub is unreachable; ' + home + ' is a remote hub home, so check its tunnel instead of starting a broker\n'
          : 'murmur broker is down; start it with: murmur serve\n',
      );
      return 2;
    }
    if (e instanceof MurmurError) {
      err(e.message + '\n');
      return 1;
    }
    if (e instanceof Error) {
      err(e.message + '\n');
      return 1;
    }
    throw e;
  }
}

async function dispatch(argv: string[], out: Sink, err: Sink, open: (url: string) => void): Promise<number> {
  const command = argv[0];
  if (command === undefined) {
    printUsage(err);
    return 1;
  }
  switch (command) {
    case 'init':
      return cmdInit(argv.slice(1), out, err);
    case 'serve':
      return cmdServe(argv.slice(1), out);
    case 'mcp':
      // The MCP SDK and zod cost more to load than everything else here, and
      // only this command needs them; hooks and sends run on every prompt.
      await (await import('./mcp.js')).runMcpServer();
      return 0;
    case 'hook':
      return cmdHook(argv.slice(1), out, err);
    case 'work':
      // The child a hook leaves behind, not typed by anybody. It exits itself, so a git that hangs cannot keep it.
      await (await import('./work.js')).runWork(argv[1] ?? '');
      return process.exit(0);
    case 'file':
      return cmdFile(argv.slice(1), out, err);
    case 'send':
      return cmdSend(argv.slice(1), out, err, 'session');
    case 'reply':
      return cmdReply(argv.slice(1), out, err);
    case 'name':
      return cmdName(argv.slice(1), out, err);
    case 'prune':
      return cmdPrune(out);
    case 'slash':
      return cmdSlash(argv.slice(1), out, err);
    case 'status':
      return cmdStatus(out);
    case 'thread':
      return cmdThread(argv.slice(1), out, err);
    case 'export':
      return cmdExport(argv.slice(1), out, err);
    case 'handoff':
      return cmdHandoff(argv.slice(1), out, err);
    case 'groups':
      return cmdGroups(argv.slice(1), out, err);
    case 'install':
      return cmdInstall(argv.slice(1), out, err);
    case 'entire':
      return cmdEntire(argv.slice(1), out, err);
    case 'dashboard':
      return cmdDashboard(argv.slice(1), out, err, open);
    default:
      err('murmur: unknown command: ' + command + '\n');
      printUsage(err);
      return 1;
  }
}

function printUsage(err: Sink): void {
  const lines = [
    'usage: murmur <command> [args]',
    '',
    'commands:',
    '  init [name]              create the murmur home and the owner peer, named after your login name',
    '  serve [--daemon]         start the broker and print the socket path',
    '  mcp                      serve the murmur MCP server over stdio',
    '  hook <event> [--client <cli>]  run one hook (session-start, prompt, stop, stop-failure, session-end, ask, answered)',
    '  send <targets> <body...> send a message; flags: --as, --mode, --refs, --thread, --file (up to 5 times)',
    '  reply <id> <body...>     reply into a thread; flags: --as, --verdict, --refs, --to, --file',
    '  file <id>                print where the file of a message is (f12); on another machine, fetch it first',
    '  name <handle>            rename the agent session this runs in',
    '  slash [args...]          the /murmur backing, sent as the owner via your session; bare prints peers and groups',
    '  prune                    remove peers with no session, message, group or connection',
    '  status                   list peers with presence and unread counts',
    '  thread [<id> [--since <n>] [--full] [--message <id>]]  no id lists recent threads',
    '  handoff [<session> | thread <id> | group <name>] [--days <1-30>] [--out <file>]',
    '         one page from which a fresh session goes on; without a name, for the session it runs in',
    '  groups [list] | groups create <name> | groups add <name> <members...>',
    '         | groups remove <name> <members...> | groups delete <name> | groups starters <name> owner|all',
  '         | groups about <name> [--description <text>] [--note <text>]',
    '  export <what> [--as html|json|csv|svg] [--out <file or folder>] [--no-paths]  write thread <id>, group <name>,',
    '         session <handle>, search <words>, usage, health, sessions, groups, map or all to files;',
    '         --no-paths leaves out folders, session ids and machine names; handles stay (also one made from a',
    '         folder name), and text inside messages is not changed',
    '  dashboard [--port N] [--no-open]  web dashboard (default port 7787) to watch and join the bus as the owner; opens your browser',
    '  dashboard --code | --at-login on|off  a sign-in code for another browser; start the dashboard with the computer',
    '  entire [--json] | entire setup | entire off | entire held | entire compare [--days N] [--json]',
    '         how this computer records its Claude Code sessions with Entire, what is held back from upload,',
    '         and which recorded commits murmur would miss',
    '  install <' + INSTALL_CLIENTS.join('|') + '>',
  ];
  err(lines.join('\n') + '\n');
}

async function cmdInit(args: string[], out: Sink, err: Sink): Promise<number> {
  const name = args[0];
  const { Store } = await import('./store.js');
  const paths = getPaths();
  ensureHome(paths);
  const store = Store.open(paths.dbPath);
  try {
    const owner = store.listPeers().find((peer) => peer.isOwner);
    if (owner === undefined) {
      if (name !== undefined && (!HANDLE_RE.test(name) || RESERVED_NAMES.includes(name))) {
        err('murmur: invalid handle: ' + name + '\n');
        return 1;
      }
      store.upsertPeer(name ?? newOwnerHandle(), null, null, true, Date.now());
    } else if (name !== undefined && name !== owner.handle) {
      err('murmur: this home belongs to ' + owner.handle + '; change the name in the dashboard under Settings\n');
    }
  } finally {
    store.close();
  }
  out(paths.home + '\n');
  return 0;
}

async function cmdServe(args: string[], out: Sink): Promise<number> {
  const paths = getPaths();
  if (isRemoteHome(paths.home)) {
    throw new Error(
      'murmur: ' + paths.home + ' is a remote hub home; start its tunnel, not a broker (delete ' +
        join(paths.home, 'remote') + ' to serve here)',
    );
  }
  if (args.includes('--daemon')) {
    // Re-spawn this exact entry file without the flag, detached from the
    // current terminal, then report success immediately.
    const self = process.argv[1] ?? '';
    const child = spawn(process.execPath, [self, 'serve'], { detached: true, stdio: 'ignore' });
    child.unref();
    return 0;
  }
  const [{ Store }, { MurmurCore }, { Broker }] = await Promise.all([
    import('./store.js'),
    import('./core.js'),
    import('./broker.js'),
  ]);
  ensureHome(paths);
  const store = Store.open(paths.dbPath);
  // An autostarted broker may run before murmur init ever did.
  if (!store.listPeers().some((peer) => peer.isOwner)) {
    store.upsertPeer(newOwnerHandle(), null, null, true, Date.now());
  }
  // Core says something only while the broker, made just below, handles a request.
  const changed = (): void => {
    broker.ntfy.poke();
    broker.assistant.poke();
  };
  const events: CoreEvents = { onAppend: changed, onStateChange: changed };
  const core = new MurmurCore(store, events);
  const broker = await Broker.start({ paths, store, core });
  out(paths.socketPath + '\n');
  let stopping = false;
  await new Promise<void>((resolve) => {
    const stop = (): void => {
      if (stopping) {
        return;
      }
      stopping = true;
      void broker
        .stop()
        .catch(() => undefined)
        .then(() => {
          store.close();
          resolve();
        });
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  });
  return 0;
}

function isHookEvent(value: string): value is HookEvent {
  return ['session-start', 'prompt', 'stop', 'stop-failure', 'session-end', 'ask', 'answered'].includes(value);
}

async function cmdHook(args: string[], out: Sink, err: Sink): Promise<number> {
  const event = args[0];
  const clientFlag = args.indexOf('--client');
  const client = clientFlag === -1 ? 'claude' : args[clientFlag + 1];
  if (event === undefined || !isHookEvent(event) || !HOOK_CLIENTS.includes(client as HookClient)) {
    err('usage: murmur hook <session-start|prompt|stop|stop-failure|session-end|ask|answered> [--client ' + HOOK_CLIENTS.join('|') + ']\n');
    return 1;
  }
  const stdinText = await readAllStdin();
  // Beside the hook, not before it: it changes neither what is printed nor the exit code. An update may be replacing the file.
  const noted = client === 'claude' && ['session-start', 'prompt', 'stop', 'session-end'].includes(event)
    ? import('./entire-record.js').then((m) => m.record(event, stdinText)).catch(() => {})
    : undefined;
  const outcome = await runHook(event, stdinText, process.env, { client: client as HookClient });
  out(withNewline(outcome.stdout));
  if (outcome.work !== undefined) startWork(process.argv[1]!, outcome.work);
  await noted;
  return outcome.exitCode;
}

function withNewline(text: string): string {
  if (text.length === 0 || text.endsWith('\n')) {
    return text;
  }
  return text + '\n';
}

function readAllStdin(): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let text = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk: string) => {
      text += chunk;
    });
    process.stdin.once('end', () => {
      resolve(text);
    });
    process.stdin.once('error', (ioErr: Error) => {
      reject(ioErr);
    });
  });
}

// Who a CLI command speaks as. --as wins. Otherwise a command run inside an
// agent session (any ancestor is a live session's host) speaks as that
// session, and one run from a plain terminal speaks as the owner. The
// /murmur surface is the human typing, so it always speaks as the owner, and
// the session it was typed in (an ancestor host) rides along as the via.
type Speaker = 'session' | 'owner';


interface ParsedFlags {
  values: Map<string, string>;
  positionals: string[];
}

// Splits --flag value pairs from positionals. Null (after printing why)
// when a flag is missing its value.
function parseFlags(args: string[], flags: string[], usage: string, name: string, err: Sink): ParsedFlags | null {
  const values = new Map<string, string>();
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] as string;
    if (flags.includes(arg)) {
      const value = args[i + 1];
      if (value === undefined) {
        err('murmur ' + name + ': flag ' + arg + ' needs a value\n' + usage + '\n');
        return null;
      }
      // --file is given once for each file; a path cannot hold a NUL.
      values.set(arg, arg === '--file' && values.has(arg) ? values.get(arg)! + '\0' + value : value);
      i += 1;
      continue;
    }
    positionals.push(arg);
  }
  return { values, positionals };
}

function splitList(value: string): string[];
function splitList(value: string | undefined): string[] | undefined;
function splitList(value: string | undefined): string[] | undefined {
  return value
    ?.split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function validAs(value: string | undefined, err: Sink): string | null | false {
  if (value === undefined) {
    return null;
  }
  if (!HANDLE_RE.test(value)) {
    // Rejected locally with the same message the broker would produce,
    // before any connection is made.
    err('invalid handle: ' + value + '\n');
    return false;
  }
  return value;
}

type Upload = { path: string; bytes: Buffer };

// Every file read and checked before any is uploaded. Null when one is refused, which err has said.
async function readFiles(flag: string | undefined, out: Sink, err: Sink): Promise<Upload[] | null> {
  const paths = flag?.split('\0') ?? [];
  if (paths.length > FILES_A_MESSAGE) {
    err('murmur: a message takes 1 to ' + String(FILES_A_MESSAGE) + ' files\n');
    return null;
  }
  const files: Upload[] = [];
  for (const path of paths) {
    // Before reading it: a huge file or a pipe is not to be taken into memory.
    const found = statSync(path);
    if (!found.isFile() || found.size > FILE_MAX) {
      err('murmur: ' + path + (found.isFile() ? ': a file is at most ' + sizeText(FILE_MAX) : ' is not a file') + '\n');
      return null;
    }
    const bytes = readFileSync(path);
    const key = keyInFile(bytes);
    if (key !== null) {
      const said = 'murmur: ' + path + ': ' + key;
      if (process.stdin.isTTY !== true) {
        err(said + '. Not sent; the owner can send the file.\n');
        return null;
      }
      out(said + '. Send it anyway? [y/N]\n');
      const lines = asker();
      const answer = await lines.line();
      lines.close();
      if (answer?.toLowerCase() !== 'y') {
        err('Not sent.\n');
        return null;
      }
    }
    files.push({ path, bytes });
  }
  return files;
}

// What an older broker refuses, said so that the owner knows what to do.
const olderThan = (what: string, refusal: string) => (e: unknown): never => {
  if (e instanceof MurmurError && e.message.startsWith(refusal)) {
    throw new MurmurError(e.code, 'This broker is older than ' + what + '. Restart the broker.');
  }
  throw e;
};
const olderThanFiles = olderThan('files', 'unknown message type');
const OLD_ACTIONS = 'action must be one of';
const olderThanAbout = olderThan('group descriptions', OLD_ACTIONS);

// The files field of a send or reply, or nothing.
async function uploadAll(client: MurmurClient, files: Upload[]): Promise<{ files?: number[] }> {
  const ids: number[] = [];
  for (const { path, bytes } of files) {
    ids.push((await uploadFile(client, basename(path), bytes).catch(olderThanFiles)).id);
  }
  return ids.length === 0 ? {} : { files: ids };
}

async function cmdFile(args: string[], out: Sink, err: Sink): Promise<number> {
  const id = /^f?(\d+)$/.exec(args[0] ?? '')?.[1];
  if (id === undefined || args.length > 1) {
    err('usage: murmur file <id>   (as a message names it: f12)\n');
    return 1;
  }
  const home = getPaths().home;
  const client = await connectCli();
  try {
    const first = await filePiece(client, Number(id), 0).catch(olderThanFiles);
    const name = diskName(first.sha, first.file.type);
    if (!isRemoteHome(home)) {
      out(join(home, 'files', name) + '\n');
      return 0;
    }
    const dir = join(home, 'fetched');
    clearOld(dir, Date.now() - FETCHED_MS, (other) => other !== name);
    const path = join(dir, name);
    if (existsSync(path) && shaOf(readFileSync(path)) === first.sha) {
      utimesSync(path, new Date(), new Date());
    } else {
      keepFile(dir, name, await downloadFile(client, first));
    }
    out(path + '\n');
    return 0;
  } finally {
    client.close();
  }
}

async function cmdSend(args: string[], out: Sink, err: Sink, speaker: Speaker): Promise<number> {
  const parsed = parseFlags(args, ['--as', '--mode', '--refs', '--thread', '--topic', '--file'], SEND_USAGE, 'send', err);
  if (parsed === null) {
    return 1;
  }
  let threadId: number | null = null;
  const threadValue = parsed.values.get('--thread');
  if (threadValue !== undefined) {
    const value = Number(threadValue);
    if (!Number.isInteger(value) || value < 0) {
      err('murmur send: --thread needs a non-negative integer, got: ' + threadValue + '\n');
      return 1;
    }
    threadId = value;
  }
  const asHandle = validAs(parsed.values.get('--as'), err);
  if (asHandle === false) {
    return 1;
  }
  const targetsArg = parsed.positionals[0];
  if (targetsArg === undefined) {
    err('murmur send: missing targets\n' + SEND_USAGE + '\n');
    return 1;
  }
  const body = parsed.positionals.slice(1).join(' ');
  if (body.length === 0) {
    err('murmur send: missing body\n' + SEND_USAGE + '\n');
    return 1;
  }
  const files = await readFiles(parsed.values.get('--file'), out, err);
  if (files === null) {
    return 1;
  }
  return sendAs(identityMessage(asHandle, speaker), targetsArg, body, threadId, parsed.values, out, files);
}

async function sendAs(
  identity: Omit<RegisterMessage, 'v' | 'id'>,
  targetsArg: string,
  body: string,
  threadId: number | null,
  flags: Map<string, string>,
  out: Sink,
  files: Upload[] = [],
): Promise<number> {
  const to = splitList(targetsArg);
  const client = await connectCli();
  try {
    await client.request<RegisterResult>(identity);
    const msg: Omit<SendMessage, 'v' | 'id'> = { type: 'send', threadId, to, body };
    const mode = flags.get('--mode');
    if (mode !== undefined) {
      // The broker validates the mode value against the wire enum.
      msg.mode = mode as DeliveryMode;
    }
    const refs = splitList(flags.get('--refs'));
    if (refs !== undefined) {
      msg.references = refs;
    }
    const topic = flags.get('--topic');
    if (topic !== undefined) {
      msg.topic = topic;
    }
    Object.assign(msg, await uploadAll(client, files));
    const result = await client.request<SendResult>(msg);
    if (topic !== undefined) {
      await noteDroppedTopic(client, result);
    }
    for (const delivery of result.deliveries) {
      out(delivery.recipient + ': ' + delivery.state + '\n');
    }
    out(
      'message ' + String(result.messageId) + ' thread ' + String(result.threadId) + ' seq ' + String(result.seq) + '\n',
    );
    if (result.continues !== undefined) {
      out('thread ' + String(result.continues) + ' is full, this went to thread ' + String(result.threadId) + ', which goes on from it\n');
    }
    printLeftOut(result.fullInbox, out);
    printTagged(result, out);
    printNotes(result.notes, out);
    return 0;
  } finally {
    client.close();
  }
}

function printTagged(result: { tagged?: string[] }, out: Sink): void {
  const tagged = result.tagged ?? [];
  if (tagged.length > 0) {
    out('tagged: ' + tagged.join(', ') + '\n');
  }
}

function printNotes(notes: string[] | undefined, out: Sink): void {
  for (const note of notes ?? []) {
    out(note + '\n');
  }
}

function printLeftOut(fullInbox: string[] | undefined, out: Sink): void {
  if (fullInbox !== undefined) {
    out('left out, inbox full: ' + fullInbox.join(', ') + '\n');
  }
}

async function cmdReply(args: string[], out: Sink, err: Sink): Promise<number> {
  const parsed = parseFlags(args, ['--as', '--verdict', '--refs', '--to', '--file'], REPLY_USAGE, 'reply', err);
  if (parsed === null) {
    return 1;
  }
  const asHandle = validAs(parsed.values.get('--as'), err);
  if (asHandle === false) {
    return 1;
  }
  const idArg = parsed.positionals[0];
  const messageId = Number(idArg);
  const body = parsed.positionals.slice(1).join(' ');
  if (idArg === undefined || !Number.isInteger(messageId) || messageId < 0 || body.length === 0) {
    err('murmur reply: need a message id and a body\n' + REPLY_USAGE + '\n');
    return 1;
  }
  const files = await readFiles(parsed.values.get('--file'), out, err);
  if (files === null) {
    return 1;
  }
  const client = await connectCli();
  try {
    await client.request<RegisterResult>(identityMessage(asHandle, 'session'));
    const msg: Omit<ReplyMessage, 'v' | 'id'> = { type: 'reply', messageId, body };
    const verdict = parsed.values.get('--verdict');
    if (verdict !== undefined) {
      // The broker validates the verdict against the wire enum.
      msg.verdict = verdict as ReplyMessage['verdict'] & string;
    }
    const refs = splitList(parsed.values.get('--refs'));
    if (refs !== undefined) {
      msg.references = refs;
    }
    const to = splitList(parsed.values.get('--to'));
    if (to !== undefined) {
      msg.to = to;
    }
    Object.assign(msg, await uploadAll(client, files));
    const result = await client.request<ReplyResult>(msg);
    if (to !== undefined) {
      out('to: ' + recipientsOf(result).join(', ') + '\n');
    }
    out('message ' + String(result.messageId) + ' thread ' + String(result.threadId) + ' seq ' + String(result.seq) + '\n');
    printLeftOut(result.fullInbox, out);
    printTagged(result, out);
    printNotes(result.notes, out);
    return 0;
  } finally {
    client.close();
  }
}

// Renames the agent session this command runs in (its host process).
async function cmdName(args: string[], out: Sink, err: Sink): Promise<number> {
  const handle = args[0];
  const host = currentHost(undefined, false);
  if (handle === undefined || !HANDLE_RE.test(handle)) {
    err('murmur name: need a valid handle (a-z, 0-9, -)\n' + NAME_USAGE + '\n');
    return 1;
  }
  if (host === null) {
    err('murmur name: cannot find the agent session this runs in\n');
    return 1;
  }
  const client = await connectCli();
  try {
    const msg = nameMessage(handle, host);
    const result = await client.request<RegisterResult>(msg);
    out(result.handle + '\n');
    return 0;
  } finally {
    client.close();
  }
}

const ENTIRE_USAGE = 'usage: murmur entire [--json] | entire setup | entire off | entire held | entire compare [--days <1-30>] [--json]';

async function cmdEntire(args: string[], out: Sink, err: Sink): Promise<number> {
  const json = args.includes('--json');
  const words = args.filter((a) => a !== '--json');
  if (words.length === 0) return entireShow(json, out);
  if (words[0] === 'compare') return entireCompare(words.slice(1), json, out, err);
  // Not in the usage: the hook starts it by itself and nobody reads what it says.
  if (args.length === 1 && args[0] === 'upload') {
    const text = process.stdin.isTTY === true ? '' : await readAllStdin();
    if (text !== '') await (await import('./entire-record.js')).sessionEnd(text);
    // Only now the upload looks at its lock, so a lock another one holds costs no event.
    const { upload } = await import('./entire-upload.js');
    await upload(getPaths().home, { ended: text !== '' }).catch(() => {});
    return 0;
  }
  const command = args[0]!;
  if (args.length !== 1 || !['setup', 'off', 'held'].includes(command)) {
    err(ENTIRE_USAGE + '\n');
    return 1;
  }
  // off takes back what was written, so it works without a broker; the others write outside murmur's home.
  const refused = await notTheOwner(command !== 'off');
  if (refused !== null) {
    err('murmur entire ' + command + ': ' + refused + '\n');
    return 1;
  }
  if (command === 'off') return entireOff(out, err);
  const asked = asker();
  try {
    return command === 'setup' ? await entireSetup(asked.line, out, err) : await entireHeld(asked.line, out);
  } finally {
    asked.close();
  }
}

async function entireOff(out: Sink, err: Sink): Promise<number> {
  const { turnOff } = await import('./entire-choose.js');
  const left = await turnOff(getPaths().home);
  out('off. The picked repositories and the notes stay.\n');
  for (const item of left) err(notPutBack(item));
  return left.length === 0 ? 0 : 1;
}

const notPutBack = (item: { file: string; why: string; lines?: string[] }): string =>
  'not put back: ' + item.file + ': ' + item.why + (item.lines ?? []).map((line) => '\n  ' + line).join('') + '\n';

// Down, or never set up: then no session is known either.
const noBroker = (e: unknown): boolean => isBrokerDown(e) || !existsSync(getPaths().tokenPath);

// Why this is not the owner at a terminal, or null. The broker knows which processes are sessions.
async function notTheOwner(needsBroker: boolean): Promise<string | null> {
  const agent = 'this is the owner\'s decision, not one for an agent\'s session';
  if (process.stdin.isTTY !== true) return 'run it yourself, in a terminal';
  if (process.env.CLAUDECODE) return agent;
  try {
    const client = await connectCli();
    try {
      return (await client.request<RegisterResult>(identityMessage(null, 'session'))).owner ? null : agent;
    } finally {
      client.close();
    }
  } catch (e) {
    if (!noBroker(e)) throw e;
    return needsBroker ? 'the broker is not running, and only it can tell that this is not an agent\'s session; start it with: murmur serve --daemon' : null;
  }
}

const inWords = (repo: FoundRepo, says: string, before: Picked | undefined): string => repo.name + ' (' + repo.dir + '): ' + says +
  (before === undefined ? '' : ', picked, counted since ' + new Date(before.since).toISOString()) + '\n';

const versionLine = (found: Found): string =>
  'Entire: ' + (found.version ?? 'not found') + (found.version !== null && !found.recentEnough ? ' (older than 0.14.1)' : '');

async function entireShow(json: boolean, out: Sink): Promise<number> {
  const { inspect, readEntire } = await import('./entire.js');
  const { readState } = await import('./entire-record.js');
  const { home } = getPaths();
  const file = readEntire(home);
  const state = readState(home);
  // With the mode off, what is still in the journal could not be put back.
  const notBack = file.mode === 'off' ? [...new Set(file.changes.map((c) => c.file))] : [];
  const { saysOf } = await import('./entire-choose.js');
  const found = await inspect(file.repos.length > 0 ? file.repos.map((r) => r.dir) : [process.cwd()]);
  const picked = new Map(file.repos.map((r) => [r.shared, r]));
  if (json) {
    const repos = found.repos.map((r) => ({ ...r, ...(picked.has(r.shared) ? { since: picked.get(r.shared)!.since } : {}) }));
    out(JSON.stringify({ mode: file.mode, ...found, repos, state, notBack }) + '\n');
    return 0;
  }
  out('mode: ' + file.mode + '\n' + versionLine(found) + '\n');
  for (const repo of found.repos) out(inWords(repo, saysOf(repo, picked.get(repo.shared)), picked.get(repo.shared)));
  // One that is picked but no longer there is not left out without a word.
  const seen = new Set(found.repos.map((r) => r.shared));
  for (const repo of file.repos) {
    if (!seen.has(repo.shared)) out(repo.name + ' (' + repo.dir + '): picked, but not found there\n');
    const last = state.uploads[repo.shared];
    if (last) out(repo.name + ': last upload ' + iso(last.at) + ', ' + String(last.waiting) + ' waited, ' + String(last.uploaded) + ' uploaded, ' +
      String(last.changed) + ' changed, ' + String(last.failed) + ' failed, ' + String(last.held) + ' held' +
      (last.kinds.length === 0 ? '' : ' (' + last.kinds.join('; ') + ')') + (last.why === undefined ? '' : ': ' + last.why) + '\n');
    const lost = state.lost[repo.shared];
    if (lost) out(repo.name + ': the last event that did not reach Entire: ' + lost.event + ', ' + iso(lost.at) + ': ' + lost.why + '\n');
  }
  for (const [session, { mb }] of Object.entries(state.sessions)) {
    out('session ' + session + ' is over the size limit (' + String(mb) + ' MB): nothing more of it is passed on\n');
  }
  for (const left of notBack) out('not put back: ' + left + '\n');
  return 0;
}

const iso = (at: number): string => new Date(at).toISOString();

// Where the sessions the broker knows on this computer were started, else the current folder.
async function sessionFolders(): Promise<string[]> {
  const { foldersOf } = await import('./entire-choose.js');
  try {
    const client = await connectCli();
    try {
      const folders = foldersOf((await client.request<StatusResult>({ type: 'status' })).peers);
      if (folders.length > 0) return folders;
    } finally {
      client.close();
    }
  } catch (e) {
    if (!noBroker(e)) throw e;
  }
  return [process.cwd()];
}

// One reader for all questions: a second one would not see the lines the first has read ahead. Null at the end of the input.
function asker(): { line: () => Promise<string | null>; close: () => void } {
  const lines = createInterface({ input: process.stdin });
  const each = lines[Symbol.asyncIterator]();
  return {
    line: async () => {
      const next = await each.next();
      return next.done === true ? null : next.value.trim();
    },
    close: () => lines.close(),
  };
}

type Line = () => Promise<string | null>;
interface Asked { shared: string; place: Place; remote?: string; whole: boolean }

// Where the checkpoints of one repository go. Null for an answer that is none. Enter keeps what there is.
async function askPlace(line: Line, offer: Offer, out: Sink): Promise<Asked | null> {
  const { isRemote } = await import('./entire-choose.js');
  const { shared, name } = offer.repo;
  if (offer.asIs) {
    out(name + ': Entire is set up there already, so "as-is": murmur changes and uploads nothing there.\n');
    return { shared, place: 'as-is', whole: false };
  }
  out(name + ': where do its checkpoints go? "here" (this computer only), "private" (a repository that is not public)\n' +
    'or "code" (with the code, to origin). Enter: ' + offer.place + '\n');
  const answer = await line();
  if (answer === null) return null;
  const place = answer === '' ? offer.place : answer;
  if (place !== 'here' && place !== 'private' && place !== 'code') return null;
  let remote: string | undefined;
  if (place === 'private') {
    out('Which repository? As github:owner/name or gitlab:owner/name.' + (offer.remote === undefined ? '' : ' Enter: ' + offer.remote) + '\n');
    const given = await line();
    remote = given === '' ? offer.remote : (given ?? undefined);
    if (!isRemote(remote)) return null;
  }
  out('Only for you ("me"), or for the whole project ("project", which writes files that are committed)? Enter: ' + (offer.whole ? 'project' : 'me') + '\n');
  const who = await line();
  if (who === null || !['', 'me', 'project'].includes(who)) return null;
  return { shared, place, ...(remote === undefined ? {} : { remote }), whole: who === '' ? offer.whole : who === 'project' };
}

// The words to set, undefined to keep what there is. Null when the input ends first.
async function askWords(line: Line, out: Sink): Promise<{ words?: string[] } | null> {
  const { wordsOf } = await import('./entire-setup.js');
  let now: string[] | null = null;
  try {
    now = wordsOf();
  } catch {
    // Said below; setting them says why.
  }
  out('Keys and emails are always filtered. Your own words that must never be in a checkpoint: ' +
    (now === null ? 'what is there cannot be read' : String(now.length) + ' now') + '.\n' +
    'One on a line, an empty line ends. An empty first line keeps them, "none" takes them out.\n');
  const words: string[] = [];
  for (;;) {
    const word = await line();
    if (word === null) return null;
    if (word === '') return words.length === 0 ? {} : { words };
    if (word === 'none' && words.length === 0) return { words: [] };
    words.push(word);
  }
}

async function entireSetup(line: Line, out: Sink, err: Sink): Promise<number> {
  const { carryOut, listed, planOf, saysOf } = await import('./entire-choose.js');
  const { home } = getPaths();
  const list = await listed(home, await sessionFolders());
  const { above, repos } = list;
  const none = (why: string): number => {
    err('murmur entire setup: ' + why + '\nnothing was changed\n');
    return 1;
  };
  out(versionLine(list.found) + '\n');
  out('compare: murmur notes what it would pass on to Entire, and records and uploads nothing.\n' +
    'record: murmur sets the repositories up for Entire, passes the session events on and uploads what is clean.\n');
  if (list.records) {
    out('Something records here already, so compare comes first: murmur passes nothing on where Entire\'s own hooks do.\n');
  }
  out('compare or record?\n');
  const mode = await line();
  if (mode !== 'compare' && mode !== 'record') return none('not a choice: ' + String(mode));

  above.forEach((a, i) => out(String(i + 1) + '. the folder ' + a.folder + ' (' + a.repos.map((r) => r.name).join(', ') +
    '). The whole conversation goes into each of these repositories.' + (a.picked ? ' Picked.' : '') + '\n'));
  repos.forEach(({ repo, before }, i) => out(String(above.length + i + 1) + '. ' + inWords(repo, saysOf(repo, before), before)));
  out('Which ones? The answer is the whole list, also of those picked before.\n');
  out('Numbers (for example 1 3), "all" (every repository, no folder) or "none" (change nothing):\n');
  const answer = (await line()) ?? '';
  if (answer === 'none') {
    out('nothing was changed\n');
    return 0;
  }
  const count = above.length + repos.length;
  const numbers = answer === 'all' ? repos.map((_, i) => above.length + i + 1) : answer.split(/[\s,]+/).map(Number);
  if (numbers.some((n) => !Number.isInteger(n) || n < 1 || n > count)) return none('not a choice: ' + answer);
  if (answer === 'all' && above.length > 0) {
    out('Left out: ' + above.map((f) => 'the folder ' + f.folder).join(', ') + '. A session started above a repository is only covered through its folder.\n');
  }
  const folders = above.filter((_, i) => numbers.includes(i + 1));
  const chosen = [...new Set([
    ...repos.filter((_, i) => numbers.includes(above.length + i + 1)).map((o) => o.repo.shared),
    ...folders.flatMap((f) => f.repos.map((r) => r.shared)),
  ])];

  const picks: Array<Asked | { shared: string }> = [];
  let words: string[] | undefined;
  if (mode === 'record') {
    for (const shared of chosen) {
      const asked = await askPlace(line, repos.find((o) => o.repo.shared === shared)!, out);
      if (asked === null) return none('not an answer to that question');
      picks.push(asked);
    }
    const asked = await askWords(line, out);
    if (asked === null) return none('the words did not end with an empty line');
    words = asked.words;
  } else {
    picks.push(...chosen.map((shared) => ({ shared })));
  }
  const plan = planOf(list, { mode, folders: folders.map((f) => f.folder), repos: picks, words });
  if ('reason' in plan) return none(plan.reason);
  // What writes outside murmur's home is listed and asked about once.
  if (mode === 'record' || plan.unpicked.length > 0) {
    out('This will be written:\n');
    for (const written of plan.writes) out('  ' + written + '\n');
    if (mode === 'record') out('A checkpoint holds the whole conversation, file contents included.\n');
    out('Go on? yes or no\n');
    if ((await line()) !== 'yes') {
      out('nothing was changed\n');
      return 0;
    }
  }

  const done = await carryOut(home, plan);
  if ('reason' in done) return none(done.reason);
  for (const { name, why, left } of done.problems) {
    for (const item of left ?? []) err(notPutBack(item));
    err('murmur entire setup: ' + name + ': ' + why + '\n');
  }
  out(mode + ' is on for ' + String(done.on) + ' repositories. ' +
    (mode === 'compare' ? 'See what it finds with: murmur entire compare' : 'See how it goes with: murmur entire') + '\n');
  return done.problems.length === 0 ? 0 : 1;
}

// The owner's terminal is the one place where the first characters of a value are shown.
async function entireHeld(line: Line, out: Sink): Promise<number> {
  const { held, pass } = await import('./entire-upload.js');
  const { plain } = await import('./work.js');
  const { home } = getPaths();
  const all = await held(home);
  if (all.length === 0) out('nothing is held back\n');
  for (const item of all) {
    out(item.repo + (item.checkpoint === '' ? '' : ', checkpoint ' + item.checkpoint) + ': ' + item.kind +
      (item.hash === '' ? '' : '; starts with "' + plain(item.start) + '", ' + String(item.length) + ' characters') + '\n');
    // A word of the owner's list, and what cannot be looked through, can never be passed.
    if (item.hash === '') continue;
    out('pass it? yes / no\n');
    const answer = await line();
    if (answer === null) break;
    if (answer === 'yes') pass(home, item.hash);
  }
  return 0;
}

async function entireCompare(args: string[], json: boolean, out: Sink, err: Sink): Promise<number> {
  const days = args.length === 0 ? 7 : args.length === 2 && args[0] === '--days' ? Number(args[1]) : 0;
  if (!Number.isInteger(days) || days < 1 || days > 30) {
    err(ENTIRE_USAGE + '\n');
    return 1;
  }
  const { compare } = await import('./entire-compare.js');
  const result = await compare(getPaths().home, { days });
  if (json) {
    out(JSON.stringify(result) + '\n');
    return 0;
  }
  const lines = [
    ...(result.from.length === 0 ? ['no repository is picked: murmur entire setup'] : []),
    ...result.from.map((f) => f.repo + ' counted since ' + new Date(f.at).toISOString()),
    'recorded by both: ' + String(result.both),
    'missed by murmur: ' + String(result.missed.length),
    ...result.missed.map((m) => '  ' + m.sha.slice(0, 10) + ' ' + m.repo + ' ' + m.title + ' (session ' + m.session + ')'),
    'noted by murmur, without a checkpoint: ' + String(result.unrecorded.length),
    ...result.unrecorded.map((u) => '  ' + u.repo + ' (session ' + u.session + ')'),
    'from before compare went on: ' + String(result.early),
    'left to Entire\'s own hooks in the project: ' + String(result.entireOwn),
    'session or checkpoint not on this computer: ' + String(result.elsewhere),
    ...(result.reason === undefined ? [] : ['not all could be read: ' + result.reason]),
  ];
  out(lines.join('\n') + '\n');
  return 0;
}

// Says so when the name the owner chose is not the one that gets used.
function warnMoved(chosen: string | null, host: string | undefined, err: Sink): void {
  if (chosen !== null && host !== chosen) {
    err(chosen + ' does not lead to this dashboard any more; change it in Settings, Access.\n');
  }
}

// Needs neither a broker nor a running dashboard: both work on the same file.
async function dashboardCode(out: Sink, err: Sink): Promise<number> {
  const access = new Access(getPaths().home);
  // Nothing to ask here: the dashboard need not be running.
  const { host: chosen, port, sharing } = access.settings();
  // The code is typed into whatever answers there, so the name must still lead here.
  const leads = chosen !== null && (await leadsHere(chosen)) !== null;
  const host = await (leads ? chosen : defaultHost());
  warnMoved(chosen, host, err);
  const address = 'http://' + host + ':' + String(port);
  out('Open ' + address + '/ and enter ' + access.typedCode().code + ' within 10 minutes.\n');
  if (!sharing) {
    out('Other devices reach it once you turn on Settings, Access, Share on the local network.\n');
  }
  return 0;
}

function dashboardAtLogin(on: boolean, out: Sink, err: Sink): number {
  const service = loginService();
  if (service === null) {
    err('murmur dashboard: --at-login is not available on this system\n');
    return 1;
  }
  service.set(on);
  out(service.path + '\ntakes effect at your next login\n');
  return 0;
}

async function cmdDashboard(args: string[], out: Sink, err: Sink, open: (url: string) => void): Promise<number> {
  if (args.includes('--code') || args.includes('--at-login')) {
    if (args.length === 1 && args[0] === '--code') {
      return dashboardCode(out, err);
    }
    if (args.length === 2 && args[0] === '--at-login' && (args[1] === 'on' || args[1] === 'off')) {
      return dashboardAtLogin(args[1] === 'on', out, err);
    }
    err('murmur dashboard: --code and --at-login go alone, and --at-login takes on or off\n' + DASHBOARD_USAGE + '\n');
    return 1;
  }
  const parsed = parseFlags(args, ['--port'], DASHBOARD_USAGE, 'dashboard', err);
  if (parsed === null) {
    return 1;
  }
  const extra = parsed.positionals.filter((p) => p !== '--no-open');
  if (extra.length > 0) {
    err('murmur dashboard: unknown argument ' + (extra[0] as string) + '\n' + DASHBOARD_USAGE + '\n');
    return 1;
  }
  const paths = getPaths();
  const access = new Access(paths.home);
  const asked = parsed.values.get('--port');
  const port = asked === undefined ? access.settings().port : Number(asked);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    err('murmur dashboard: --port needs an integer from 0 to 65535\n' + DASHBOARD_USAGE + '\n');
    return 1;
  }
  const token = readToken(paths);
  // Port 0 is a free port for this run only.
  const remember = (): void => {
    if (asked !== undefined && port !== 0) {
      access.set({ port });
    }
  };
  // The address goes to the first name that proves it leads to this dashboard:
  // a name can move to another machine, and the page carries a sign-in code.
  const announce = async (at: number): Promise<void> => {
    const chosen = access.settings().host;
    let host: string | undefined;
    for (const name of [chosen, await defaultHost(), 'localhost']) {
      if (name !== null && (await leadsToUs(name, at, token))) {
        host = name;
        break;
      }
    }
    warnMoved(chosen, host, err);
    const address = 'http://' + (host ?? 'localhost') + ':' + String(at);
    out('murmur dashboard: ' + address + '/\n');
    // Without a browser to open, no code: the login service's output lands in a log.
    if (parsed.positionals.includes('--no-open')) {
      return;
    }
    if (host === undefined) {
      err('murmur dashboard: no name proved to lead here, so no browser was opened\n');
      return;
    }
    const { code } = access.typedCode();
    open(access.forwardPage(address));
    out('If no browser opens, open that address and enter the code ' + code + ' (10 minutes).\n');
  };
  const taken = (): number => {
    err(
      'murmur dashboard: port ' + String(port) +
        ' is taken by another program. If it is an older murmur dashboard, stop it; otherwise choose another port with --port.\n',
    );
    return 1;
  };
  // Asked first: on macOS listening succeeds beside a program on 127.0.0.1.
  if (port !== 0) {
    const holder = await whoHolds(port, token);
    if (holder === 'us') {
      remember();
      await announce(port);
      return 0;
    }
    if (holder === 'other') {
      return taken();
    }
  }
  const client = new LastingClient({
    connect: () => MurmurClient.connect({ socketPath: paths.socketPath, token: readToken(paths) }),
    hello: () => ({ ...identityMessage(null, 'owner'), dashboard: true }),
  });
  await client.open(() => connectBroker({ socketPath: paths.socketPath, token }));
  if (!client.up) {
    err('murmur dashboard: the broker is not reachable, trying again until it is\n');
  }
  const { startDashboard } = await import('./dashboard.js');
  let dash: Awaited<ReturnType<typeof startDashboard>>;
  try {
    dash = await startDashboard(client, { port, access, busToken: token, login: loginService(), log: out });
  } catch (e) {
    client.close();
    if ((e as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      return taken();
    }
    throw e;
  }
  remember();
  await announce(dash.port);
  return new Promise<number>((resolve) => {
    let done = false;
    const finish = (): void => {
      if (done) {
        return;
      }
      done = true;
      process.off('SIGINT', finish);
      process.off('SIGTERM', finish);
      client.close();
      void dash.close().then(() => {
        resolve(0);
      });
    };
    process.once('SIGINT', finish);
    process.once('SIGTERM', finish);
  });
}

async function connectCli(): Promise<MurmurClient> {
  const paths = getPaths();
  const token = readToken(paths);
  return connectBroker({ socketPath: paths.socketPath, token });
}

// One formatted line per peer, exactly as the status view prints them. The
// slash discovery view reuses these so the two can never drift apart.
async function statusLines(): Promise<string[]> {
  const client = await connectCli();
  try {
    const result = await client.request<StatusResult>({ type: 'status' });
    return result.peers.map((peer) => {
      let line = peer.handle + ' ' + peer.presence + (peer.client === null ? '' : ' ' + peer.client) + ' unread ' + String(peer.unread);
      if (peer.display !== null) {
        line += ' ' + peer.display;
      }
      return line;
    });
  } finally {
    client.close();
  }
}

async function cmdStatus(out: Sink): Promise<number> {
  const lines = await statusLines();
  for (const line of lines) {
    out(line + '\n');
  }
  return 0;
}

async function cmdPrune(out: Sink): Promise<number> {
  const client = await connectCli();
  try {
    const result = await client.request<PruneResult>({ type: 'prune' });
    for (const handle of result.removed) {
      out(handle + '\n');
    }
    if (result.removed.length === 0) {
      out('nothing to prune\n');
    }
    return 0;
  } finally {
    client.close();
  }
}

async function cmdThread(args: string[], out: Sink, err: Sink): Promise<number> {
  let full = false;
  let sinceSeq: number | null = null;
  let messageId: number | undefined;
  // Set by --group and --no-group, or by --remove and --add.
  let change: Pick<ThreadUpdateMessage, 'group' | 'left' | 'handle'> | undefined;
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined) {
      break;
    }
    if (arg === '--full') {
      full = true;
      continue;
    }
    if (arg === '--no-group') {
      change = { group: null };
      continue;
    }
    if (arg === '--group' || arg === '--remove' || arg === '--add') {
      const value = args[i + 1];
      if (value === undefined) {
        err('murmur thread: ' + arg + ' needs a value\n' + THREAD_USAGE + '\n');
        return 1;
      }
      change = arg === '--group' ? { group: value } : { left: arg === '--remove', handle: value };
      i += 1;
      continue;
    }
    if (arg === '--message') {
      const parsed = Number(args[i + 1]);
      if (args[i + 1] === undefined || !Number.isInteger(parsed) || parsed < 0) {
        err('murmur thread: --message needs a non-negative integer\n' + THREAD_USAGE + '\n');
        return 1;
      }
      i += 1;
      messageId = parsed;
      continue;
    }
    if (arg === '--since') {
      const value = args[i + 1];
      if (value === undefined) {
        err('murmur thread: --since needs a value\n' + THREAD_USAGE + '\n');
        return 1;
      }
      i += 1;
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 0) {
        err('murmur thread: --since needs a non-negative integer, got: ' + value + '\n');
        return 1;
      }
      sinceSeq = parsed;
      continue;
    }
    positionals.push(arg);
  }
  const idArg = positionals[0];
  if (idArg === undefined && !full && sinceSeq === null && messageId === undefined && change === undefined) {
    const client = await connectCli();
    try {
      // As the owner outside a session, which alone is told the assistant's titles.
      await client.request<RegisterResult>(identityMessage(null, 'session'));
      const list: Omit<ThreadsMessage, 'v' | 'id'> = { type: 'threads' };
      for (const t of await client.request<ThreadListEntry[]>(list)) {
        out('t' + String(t.threadId) + ' s' + String(t.latestSeq) + ' ' + new Date(t.lastAt).toISOString() + ' ' +
          t.participants.join(',') + ' ' + String(t.messages) + ' ' +
          // A title has the topic beside it.
          (t.title === undefined ? t.first : t.title + (t.name === null ? '' : ' | ' + t.name)) + '\n');
      }
      return 0;
    } finally {
      client.close();
    }
  }
  if (idArg === undefined) {
    err('murmur thread: missing thread id\n' + THREAD_USAGE + '\n');
    return 1;
  }
  const threadId = Number(idArg);
  if (!Number.isInteger(threadId) || threadId < 0) {
    err('murmur thread: thread id must be a non-negative integer, got: ' + idArg + '\n');
    return 1;
  }
  const client = await connectCli();
  try {
    if (change !== undefined) {
      await client.request<RegisterResult>(identityMessage(null, 'session'));
      const update: Omit<ThreadUpdateMessage, 'v' | 'id'> = { type: 'thread-update', threadId, ...change };
      const updated = await client.request<ThreadInfo>(update);
      out(change.handle === undefined
        ? 'thread ' + String(threadId) + ' is in ' + (updated.group ?? 'no group') + '\n'
        : change.handle + (change.left === true ? ' is out of' : ' is in') + ' thread ' + String(threadId) + '\n');
      return 0;
    }
    // A person reading a thread gets all of it; the newest-50 default is for agents.
    const msg: Omit<ThreadMessage, 'v' | 'id'> = {
      type: 'thread', threadId, sinceSeq: sinceSeq ?? -1, full, ...(messageId !== undefined ? { messageId } : {}),
      ...(isRemoteHome(getPaths().home) ? { away: true } : {}),
    };
    const result = await client.request<ThreadResult>(msg);
    if (result.continues !== undefined) {
      out('goes on from thread ' + String(result.continues) + '\n');
    }
    if (result.continuedBy !== undefined) {
      out('goes on in thread ' + String(result.continuedBy) + '\n');
    }
    for (const message of result.messages) {
      const text = full || messageId !== undefined ? (message.body as string) : message.firstLine;
      out(String(message.seq) + ' ' + message.sender + ' ' + text + '\n');
    }
    return 0;
  } finally {
    client.close();
  }
}

const EXPORT_VALUED = ['--as', '--out'];

// A mistyped --no-paths must not become a search word, nor --no-paths the name given to --out.
function wrongFlag(args: string[], valued = EXPORT_VALUED, bare = ['--no-paths']): string | null {
  for (const [i, arg] of args.entries()) {
    if (!arg.startsWith('--')) continue;
    const before = args[i - 1] as string;
    if (valued.includes(before)) return 'flag ' + before + ' needs a value, not ' + arg;
    if (!bare.includes(arg) && !valued.includes(arg)) return 'unknown flag ' + arg;
  }
  return null;
}

async function cmdExport(args: string[], out: Sink, err: Sink): Promise<number> {
  const wrong = wrongFlag(args);
  if (wrong !== null) {
    err('murmur export: ' + wrong + '\n' + EXPORT_USAGE + '\n');
    return 1;
  }
  const parsed = parseFlags(args.filter((a) => a !== '--no-paths'), EXPORT_VALUED, EXPORT_USAGE, 'export', err);
  if (parsed === null) {
    return 1;
  }
  const [what, ...rest] = parsed.positionals;
  if (what === undefined) {
    err(EXPORT_USAGE + '\n');
    return 1;
  }
  const client = await connectCli();
  try {
    // Run inside an agent's session, this speaks as that session: what only the owner may read stays refused.
    // export: what it reads goes into files, not into a session, so the broker counts none of it as served.
    const identity = { ...identityMessage(null, 'session'), export: true };
    await client.request<RegisterResult>(identity);
    // Loaded here: no other command needs it.
    const { runExport } = await import('./export.js');
    const paths = await runExport(
      {
        request: (msg) => client.request(msg),
        now: Date.now(),
        zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        cwd: process.cwd(),
        version: (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version,
      },
      {
        what, args: rest, as: parsed.values.get('--as') ?? null, out: parsed.values.get('--out') ?? null, noPaths: args.includes('--no-paths'),
      },
    );
    for (const path of paths) {
      out(path + '\n');
    }
    return 0;
  } finally {
    client.close();
  }
}

// Whom the positionals name, or nothing when they are not what the usage says.
function handoffOf(words: string[]): Pick<HandoffMessage, 'session' | 'thread' | 'group'> | null {
  const [first, second, ...rest] = words;
  if (first === undefined) return {};
  if (first === 'thread' || first === 'group') {
    if (second === undefined || rest.length > 0 || (first === 'thread' && !/^[1-9]\d*$/.test(second))) return null;
    return first === 'thread' ? { thread: Number(second) } : { group: second };
  }
  return second === undefined ? { session: first } : null;
}

async function cmdHandoff(args: string[], out: Sink, err: Sink): Promise<number> {
  const refuse = (why: string): number => {
    err('murmur handoff: ' + why + '\n' + HANDOFF_USAGE + '\n');
    return 1;
  };
  const wrong = wrongFlag(args, ['--days', '--out'], []);
  if (wrong !== null) return refuse(wrong);
  const parsed = parseFlags(args, ['--days', '--out'], HANDOFF_USAGE, 'handoff', err);
  if (parsed === null) return 1;
  const whom = handoffOf(parsed.positionals);
  if (whom === null) return refuse('name one session, thread <id> or group <name>');
  const days = parsed.values.get('--days');
  if (days !== undefined && !(/^\d+$/.test(days) && Number(days) >= 1 && Number(days) <= HANDOFF_DAYS_MAX)) {
    return refuse('--days takes a whole number from 1 to ' + String(HANDOFF_DAYS_MAX));
  }
  const client = await connectCli();
  let result: HandoffResult;
  try {
    // export: asking marks nothing as read and counts nothing as served.
    const identity = { ...identityMessage(null, 'session'), export: true };
    await client.request<RegisterResult>(identity);
    const msg: Omit<HandoffMessage, 'v' | 'id'> = { type: 'handoff', ...whom, ...(days === undefined ? {} : { days: Number(days) }), machine: thisMachine() };
    result = await client.request<HandoffResult>(msg);
  } catch (e) {
    if (e instanceof MurmurError && e.message.startsWith('unknown message type')) {
      err('murmur handoff: the broker is older than this command; restart it\n');
      return 1;
    }
    throw e;
  } finally {
    client.close();
  }
  return writeHandoff(result, parsed.values.get('--out'), out, err);
}

async function writeHandoff(result: HandoffResult, file: string | undefined, out: Sink, err: Sink): Promise<number> {
  // Loaded here: no other command needs them.
  const { handoffLocal } = await import('./handoff-local.js');
  const { handoffText } = (await import(new URL('../dashboard/handoff-text.js', import.meta.url).href)) as {
    handoffText: (result: HandoffResult, local: HandoffLocal, zone: string) => string;
  };
  const page = handoffText(result, await handoffLocal(result), Intl.DateTimeFormat().resolvedOptions().timeZone);
  if (file === undefined) {
    out(page);
    return 0;
  }
  try {
    writeFileSync(file, page, { flag: 'wx', mode: 0o600 });
  } catch (e) {
    err('murmur handoff: nothing written: ' + (e as Error).message + '\n');
    return 1;
  }
  out(resolve(file) + '\n');
  return 0;
}

// Runs one groups action and returns one formatted line per group, exactly as
// the groups view prints them; the slash discovery view reuses the list form.
async function groupsRequest(action: GroupAction, name?: string, members?: string[], extra: Partial<Pick<GroupsMessage, 'starters' | 'description' | 'note'>> = {}): Promise<GroupsResult[]> {
  const client = await connectCli();
  try {
    // The owner's to set: run inside an agent's session, this speaks as that session and is refused.
    if (Object.keys(extra).length > 0) {
      await client.request<RegisterResult>(identityMessage(null, 'session'));
    }
    const msg: Omit<GroupsMessage, 'v' | 'id'> = { type: 'groups', action, ...extra };
    if (name !== undefined) {
      msg.name = name;
    }
    if (members !== undefined) {
      msg.members = members;
    }
    return await client.request<GroupsResult[]>(msg);
  } finally {
    client.close();
  }
}

const groupLine = (group: GroupsResult): string =>
  group.name + ':' + (group.members.length > 0 ? ' ' + group.members.join(', ') : '') + (group.description === undefined ? '' : ' (' + group.description + ')');

async function cmdGroupsAbout(args: string[], out: Sink, err: Sink): Promise<number> {
  const [name, ...flags] = args;
  const patch: { description?: string | null; note?: string | null } = {};
  for (let i = 0; i < flags.length; i += 2) {
    const [flag, value] = [flags[i], flags[i + 1]];
    if ((flag !== '--description' && flag !== '--note') || value === undefined) {
      err('murmur groups about: expected --description <text> or --note <text>\n' + GROUPS_USAGE + '\n');
      return 1;
    }
    patch[flag === '--note' ? 'note' : 'description'] = value === '' ? null : value;
  }
  if (name === undefined) {
    err('murmur groups about: missing group name\n' + GROUPS_USAGE + '\n');
    return 1;
  }
  const changes = flags.length > 0;
  if (!changes) {
    // An older broker lists no description, as for a group without one. Asked about no group, it alone refuses the action; the refusal of a newer one says nothing.
    await groupsRequest('about').catch((e: unknown) => {
      if (String(e).includes(OLD_ACTIONS)) olderThanAbout(e);
    });
  }
  const groups = await groupsRequest(changes ? 'about' : 'list', changes ? name : undefined, undefined, patch).catch(olderThanAbout);
  const found = groups.find((g) => g.name === name.replace(/^@/, ''));
  if (found === undefined) {
    err('murmur groups about: unknown group: ' + name + '\n');
    return 1;
  }
  out('description: ' + (found.description ?? '') + '\nnote: ' + (found.note ?? '') + '\n');
  return 0;
}

async function cmdGroups(args: string[], out: Sink, err: Sink): Promise<number> {
  const sub = args[0];
  if (sub === 'about') {
    return cmdGroupsAbout(args.slice(1), out, err);
  }
  let action: GroupAction = 'list';
  let name: string | undefined;
  let members: string[] | undefined;
  let starters: GroupsMessage['starters'];
  if (sub === undefined || sub === 'list') {
    action = 'list';
  } else if (sub === 'create' || sub === 'delete') {
    const value = args[1];
    if (value === undefined) {
      err('murmur groups ' + sub + ': missing group name\n' + GROUPS_USAGE + '\n');
      return 1;
    }
    action = sub;
    name = value;
  } else if (sub === 'add' || sub === 'remove') {
    const value = args[1];
    const rest = args.slice(2);
    if (value === undefined || rest.length === 0) {
      err('murmur groups ' + sub + ': need a group name and at least one member\n' + GROUPS_USAGE + '\n');
      return 1;
    }
    action = sub;
    name = value;
    members = rest;
  } else if (sub === 'starters') {
    const who = args[2];
    if (args[1] === undefined || (who !== 'owner' && who !== 'all')) {
      err('murmur groups starters: need a group name and owner or all\n' + GROUPS_USAGE + '\n');
      return 1;
    }
    action = sub;
    name = args[1];
    starters = who;
  } else {
    err('murmur groups: unknown action: ' + sub + '\n' + GROUPS_USAGE + '\n');
    return 1;
  }
  for (const group of await groupsRequest(action, name, members, starters === undefined ? {} : { starters })) {
    out(groupLine(group) + '\n');
  }
  return 0;
}

// The backing of the /murmur command, always speaking as the owner. The
// whole argument text arrives either on stdin (--stdin: the command file
// feeds it through a quoted heredoc so no shell ever parses the message)
// or as one shell-escaped word (gemini): the first word is the targets,
// the rest is the body, verbatim. Bare, it is the discovery surface:
// usage, then peers as status prints them, then groups as the groups list
// prints them.
async function cmdSlash(args: string[], out: Sink, err: Sink): Promise<number> {
  let words = args;
  const oneWord = args.length === 1 && /\s/.test(args[0] as string);
  if (args[0] === '--stdin' || oneWord) {
    let text = (oneWord ? (args[0] as string) : await readAllStdin()).trim();
    // Claude Code rewrites a "!" that starts a word in $ARGUMENTS to "\!"
    // (its guard against injected shell blocks); undo exactly that.
    if (args[1] === '--claude-escaped') {
      text = text.replace(/(^|\s)\\!/g, '$1!');
    }
    const match = /^(\S+)\s+([\s\S]+)$/.exec(text);
    if (match !== null) {
      return sendAs(identityMessage(null, 'owner'), match[1] as string, match[2] as string, null, new Map(), out);
    }
    words = text.length === 0 ? [] : [text];
  }
  const sub = words[0];
  if (sub === 'status') {
    return cmdStatus(out);
  }
  if (sub === 'groups') {
    return cmdGroups(words.slice(1), out, err);
  }
  if (sub !== undefined) {
    return cmdSend(words, out, err, 'owner');
  }
  const peers = await statusLines();
  const groups = (await groupsRequest('list')).map(groupLine);
  out(SLASH_USAGE + '\n');
  out('\npeers:\n');
  for (const line of peers) {
    out(line + '\n');
  }
  out('\ngroups:\n');
  for (const line of groups) {
    out(line + '\n');
  }
  return 0;
}

async function cmdInstall(args: string[], out: Sink, err: Sink): Promise<number> {
  const name = args[0];
  if (name === undefined || !INSTALL_CLIENTS.includes(name as InstallClient)) {
    err('usage: murmur install <' + INSTALL_CLIENTS.join('|') + '>\n');
    return 1;
  }
  for (const line of await installClient(name as InstallClient)) {
    out(line + '\n');
  }
  return 0;
}

// The entry guard lives in one function so every branch of it is attributed
// to a function body, which the v8 coverage provider credits reliably even
// when a second module instance (a dynamic re-import) runs the entry path.
function runWhenEntry(): boolean {
  const isEntry: boolean = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
  if (isEntry) {
    void runCli(process.argv.slice(2)).then((code: number) => {
      process.exit(code);
    });
  }
  return isEntry;
}
runWhenEntry();

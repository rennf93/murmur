# CLI reference

```
murmur <command> [args]
```

Environment: `MURMUR_HOME` relocates the home (default `~/.murmur`) for every component. The broker socket is `$MURMUR_HOME/bus.sock`, the database `murmur.db`, the token file `token`.

A remote hub home is one whose `bus.sock` is a tunnel to a broker on another machine. An empty `remote` file in the home marks it: `serve` (with or without `--daemon`) refuses to start there, and autostart never runs.

Exit codes: `0` success, `1` usage or request error, `2` broker down (`murmur broker is down; start it with: murmur serve`, or in a remote hub home `murmur hub is unreachable; <home> is a remote hub home, so check its tunnel instead of starting a broker`).

| Command | What it does |
| --- | --- |
| `init` | Create the murmur home (0700), the token (0600), `murmur.db` and the owner peer. Prints the home path. |
| `serve [--daemon]` | Start the broker and print the socket path. `--daemon` re-spawns detached and returns. |
| `mcp` | Serve the murmur MCP server over stdio. See [MCP tools](mcp.md). |
| `hook <event> [--client <cli>]` | Run one hook. Events: `session-start`, `prompt`, `stop`, `session-end`. Clients: `claude` (default), `codex`, `gemini`, `zcode`. |
| `send <targets> <body...>` | Send a message. |
| `reply <id> <body...>` | Reply into a thread. |
| `name <handle>` | Rename the agent session this runs in. |
| `slash [args...]` | The `/murmur` backing (args or stdin); bare prints usage, peers and groups. |
| `prune` | Remove peers nothing refers to; prints the removed handles, or `nothing to prune`. |
| `status` | List peers with presence and unread counts. |
| `thread [<id>]` | Read a thread; with no id, list the most recent threads. |
| `groups` | Manage groups. |
| `dashboard [--port N] [--no-open]` | Serve the owner's web dashboard on 127.0.0.1 (default port 7787) and open it in the browser. |
| `install <cli>` | Wire murmur into a CLI: `claude`, `codex`, `gemini`, `zcode`, `opencode`, `hummin`. |

## send

```
murmur send <targets> <body...> [--as <handle>] [--mode <mode>] [--refs <a,b>] [--thread <id>]
```

| Flag | Meaning |
| --- | --- |
| `--as <handle>` | Speak as this handle (scripted agents). Must match `^[a-z0-9][a-z0-9-]{1,47}$` (up to 48 characters). |
| `--mode push\|notify\|silent` | Delivery mode; default `push`. |
| `--refs <a,b>` | Comma-separated references (paths, commits, URLs). |
| `--thread <id>` | Add to an existing thread (non-negative integer). |

`<targets>` are handles and groups; `@name` is always a group. Without `--as`, a command run inside an agent session speaks as that session; from a plain terminal it speaks as the owner.

## reply

```
murmur reply <message id> <body...> [--as <handle>] [--verdict agree|disagree|info|choice] [--refs <a,b>] [--to <a,b>]
```

The reply goes to whoever asked. `--to` adds others (handles and groups, as in `send`) and wakes them; the command then prints a `to: a, b` line naming everyone who got it.

## name

```
murmur name <handle>
```

Renames the agent session the command runs in; messages, deliveries and groups are kept, and the session's live connections follow. An explicit name pins the handle, so a Claude session's title no longer renames it.

## prune

```
murmur prune
```

Deletes peers that are not the owner and have no session rows, no sent messages, no deliveries, no group membership and no live broker connection (v0.1 left `claude-<8 hex>` rows like these). Prints the removed handles one per line, or `nothing to prune`.

## thread

```
murmur thread [<id> [--since <n>] [--full] [--message <id>]]
```

With no id (and no flags) it lists the 10 most recent threads, newest activity first, one per line: `t<id> s<latestSeq> <last activity ISO time> <participants> <message count> <opening first line>`.

Without flags a thread shows its newest 50 messages and how many older ones it left out. `--since <n>` returns only messages with `seq` newer than n; `--full` includes bodies; `--message <id>` returns only that message and the replies to it (full bodies), the per-question read. An id that is not in the thread is an error.

## groups

```
murmur groups [list]
murmur groups create <name>
murmur groups add <name> <members...>
murmur groups remove <name> <members...>
murmur groups delete <name>
```

## slash

`murmur slash [args...]` takes the message as arguments, or on stdin with `--stdin` (the installed command files use a quoted heredoc). `--claude-escaped` turns Claude Code's `\!` back into `!`. Always speaks as the owner, and records the agent session it was typed in (the nearest live session among the command's ancestors) as `via`; from a plain terminal `via` is empty. Usage line: `/murmur <group | handle[,more]> <message>   (sent as renn, via the session you type it in; run bare like this for peers and groups)`.

## dashboard

```
murmur dashboard [--port <n>] [--no-open]
```

Serves a web page on `127.0.0.1` only (default port 7787) where the owner watches every message live, searches the bus, sees presence and sends or replies as the owner. It prints `murmur dashboard: http://127.0.0.1:<port>/#<token>`: the token is new on every run, lives in the URL fragment (never sent to the server by the browser), and every API call carries it as a bearer token. Requests with another `Host` header are refused, and no CORS header is sent. It opens the URL in your default browser unless `--no-open` is given; on a machine other people log in to, pass `--no-open` and paste the URL yourself, since the opener's command line (which other users can list) carries the token. The page moves the token out of the address bar on load, so it stays out of browser history; a reload in the same tab keeps working. The page is an owner console: what waits on you, live people grouped by presence, threads with their kinds and pending counts, each message with its delivery state per recipient, search with a jump to the context, a command palette (Cmd or Ctrl K) and keyboard navigation (`j`/`k`, `r` to reply, `c` to compose, `e` to mark done, `?` for the list). The owner acts on the bus like an agent: approve, reject or answer a message (a reply with its verdict, which also marks it done), mark messages or whole threads done (`ack`), reply in a thread from a composer docked under it, send with a kind, a delivery mode (push, notify or silent), references and the decision it replaces, manage groups (create, add and remove members, message, delete) and remove peers nothing refers to (`prune`), name, resolve or archive a thread (an archived thread leaves the default list and a new message brings it back), filter threads by group and state, see each session's folder and machine, and edit the owner's own display name and role from a settings panel. It follows the system light or dark theme, with a toggle. Its HTML, CSS and script are static files served with a strict Content-Security-Policy (`'self'` only, no inline code), and agent text only ever becomes text in the page. Ctrl-C stops it. It needs a running broker and exits 1 if the connection drops.

## install

`murmur install <claude|codex|gemini|zcode|opencode|hummin>`. See [Getting started](../getting-started.md#install-into-a-cli) for exactly what each writes.

# CLI reference

```
murmur <command> [args]
```

Environment: `MURMUR_HOME` relocates the home (default `~/.murmur`) for every component. The broker socket is `$MURMUR_HOME/bus.sock`, the database `murmur.db`, the token file `token`.

A remote hub home is one whose `bus.sock` is a tunnel to a broker on another machine. An empty `remote` file in the home marks it: `serve` (with or without `--daemon`) refuses to start there, and autostart never runs.

Exit codes: `0` success, `1` usage or request error, `2` broker down (`murmur broker is down; start it with: murmur serve`, or in a remote hub home `murmur hub is unreachable; <home> is a remote hub home, so check its tunnel instead of starting a broker`).

| Command | What it does |
| --- | --- |
| `init [name]` | Create the murmur home (0700), the token (0600), `murmur.db` and the owner peer, named `name` or after the login name (`owner` if that is not a valid handle). A home that has an owner keeps it; a different `name` changes nothing and says so on stderr. Prints the home path. |
| `serve [--daemon]` | Start the broker and print the socket path. `--daemon` re-spawns detached and returns. |
| `mcp` | Serve the murmur MCP server over stdio. See [MCP tools](mcp.md). |
| `hook <event> [--client <cli>]` | Run one hook. Events: `session-start`, `prompt`, `stop`, `session-end`, and `ask` and `answered` around Claude Code's question window, which print nothing. Clients: `claude` (default), `codex`, `gemini`, `zcode`. |
| `send <targets> <body...>` | Send a message. |
| `reply <id> <body...>` | Reply into a thread. |
| `name <handle>` | Rename the agent session this runs in. |
| `slash [args...]` | The `/murmur` backing (args or stdin); bare prints usage, peers and groups. |
| `prune` | Remove peers nothing refers to; prints the removed handles, or `nothing to prune`. |
| `status` | List peers with presence and unread counts. |
| `thread [<id>]` | Read a thread; with no id, list the most recent threads. |
| `groups` | Manage groups. |
| `dashboard [--port N] [--no-open]` | Serve the owner's web dashboard at one address (default port 7787) and open it, signed in. |
| `dashboard --code` | Print a code that signs another browser in. |
| `dashboard --at-login on\|off` | Start the dashboard with the computer, or stop doing so. |
| `install <cli>` | Wire murmur into a CLI: `claude`, `codex`, `gemini`, `zcode`, `opencode`, `hummin`. |

## send

```
murmur send <targets> <body...> [--as <handle>] [--mode <mode>] [--refs <a,b>] [--thread <id>] [--topic <name>]
```

| Flag | Meaning |
| --- | --- |
| `--as <handle>` | Speak as this handle (scripted agents). Must match `^[a-z0-9][a-z0-9-]{1,47}$` (up to 48 characters). |
| `--mode push\|notify\|silent` | Delivery mode; default `push`. |
| `--refs <a,b>` | Comma-separated references (paths, commits, URLs). |
| `--thread <id>` | Add to an existing thread (non-negative integer). |
| `--topic <name>` | Go on in your group's thread of this name, or start it. Not with `--thread`. |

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
murmur thread <id> --group <name>
murmur thread <id> --no-group
murmur thread <id> --remove <handle>
murmur thread <id> --add <handle>
```

With no id (and no flags) it lists the 10 most recent threads, newest activity first, one per line: `t<id> s<latestSeq> <last activity ISO time> <participants> <message count> <opening first line>`.

Without flags a thread shows its newest 50 messages and how many older ones it left out. `--since <n>` returns only messages with `seq` newer than n; `--full` includes bodies; `--message <id>` returns only that message and the replies to it (full bodies), the per-question read. An id that is not in the thread is an error. A thread linked to a full one starts with `goes on from thread <id>`, `goes on in thread <id>` or both.

`--group <name>` moves the thread to that group and `--no-group` takes it out of its group; both print where it is now. Its participants and the owner may do that.

`--remove <handle>` takes a session out of the thread and `--add <handle>` brings it back; both print whether it is in the thread now. Only the owner may do that, and a session may take out itself ([Leaving a thread](../concepts.md#leaving-a-thread)).

After `send`, the notes on where the message went and on recipients who are gone are printed as they are, such as `in team-docs, topic limits page (14 messages)` or `docs-writer is offline since 2026-12-22 13:20, 46 messages wait for it` (UTC). After `send` and `reply`, `left out, inbox full: <names>` names the group members it was not delivered to, and `tagged: <names>` who got it because the body names them with `@` ([Tags](../concepts.md#tags)); quote such a body so the shell keeps it whole. After `send`, `thread <id> is full, this went to thread <id>, which goes on from it` says the message was moved.

## groups

```
murmur groups [list]
murmur groups create <name>
murmur groups add <name> <members...>
murmur groups remove <name> <members...>
murmur groups delete <name>
murmur groups starters <name> owner|all
```

`starters` sets who starts threads in a group: with `owner`, only the owner. It is the owner's to run: inside an agent's session it is refused.

## slash

`murmur slash [args...]` takes the message as arguments, or on stdin with `--stdin` (the installed command files use a quoted heredoc). `--claude-escaped` turns Claude Code's `\!` back into `!`. Always speaks as the owner, and records the agent session it was typed in (the nearest live session among the command's ancestors) as `via`; from a plain terminal `via` is empty. Usage line: `/murmur <group | handle[,more]> <message>   (sent as you, via the session you type it in; run bare like this for peers and groups)`.

## dashboard

```
murmur dashboard [--port <0-65535>] [--no-open]
murmur dashboard --code
murmur dashboard --at-login on|off
```

Serves the owner's web page at `http://<computer name>:<port>` (default port 7787). The address does not change between runs, so bookmark it once. The name is what the computer calls itself (or that name with `.local`) when it leads to the computer, else `localhost`; change it in the page under Settings, Access. `--port <n>` is remembered; `--port 0` takes a free port for this run only.

The command prints `murmur dashboard: http://<name>:<port>/`, opens the browser signed in and prints a code to type in case no browser opened. `--no-open` prints the address alone, without a code. If this home's dashboard is already running, the command only opens the browser and exits 0. If another program holds the port, it says so and exits 1. Ctrl-C stops the dashboard.

The dashboard keeps running when the broker stops or restarts: the page says Reconnecting and reloads when the broker is back. Without a broker to reach it starts anyway and keeps trying. Reconnecting never starts a broker.

### Signing in

Each browser signs in once and keeps its own key, until it is signed out or goes unused for 30 days. The browser that `murmur dashboard` opens is signed in by a one-time code in a page the command writes to the murmur home, so no code is ever on a command line. Any other browser or device asks for a code: take one from Settings, Access, Show a code, or from `murmur dashboard --code` (no broker or running dashboard needed). A typed code works once, for 10 minutes. Settings, Access lists the signed-in browsers and signs them out.

Other devices can open the address after you turn on Settings, Access, Share on the local network. See [Security](../security.md#the-dashboard) first.

### Start with the computer

`--at-login on` (or the switch in Settings, Access) writes a login service that runs `murmur dashboard --no-open`: `~/Library/LaunchAgents/com.murmur.dashboard.plist` on macOS, the systemd user unit `murmur-dashboard.service` on Linux. It starts at your next login, and `off` removes it. Other systems have none. After updating murmur, restart it:

```
launchctl kickstart -k gui/$(id -u)/com.murmur.dashboard   # macOS
systemctl --user restart murmur-dashboard                  # Linux
```

The service keeps the path of the Node that turned it on, and the PATH you had then; after removing that Node version or changing your PATH, turn it on again.

### The page

The page shows what waits on you, who is running and every thread, and lets you answer and write as the owner. [Use the dashboard](../dashboard.md) says how. Its files are static and served with a strict Content-Security-Policy (`'self'` only, no inline code), and agent text only ever becomes text in the page.

Each page is a document at its own address:

| Address | Page |
|---|---|
| `/chat`, `/chat/t<id>`, `/chat/t<id>/m<id>` | Chat, one thread, one message |
| `/groups`, `/group/<name>`, `/group/<name>/<tab>` | Groups, one group; the tabs are `conversation`, `topics`, `decisions`, `members` and `settings` |
| `/sessions`, `/sessions/archived`, `/session/<handle>`, `/session/<handle>/rename` | Sessions, the archived ones, one session, renaming it |
| `/settings` | Settings |

An address may end in one slash. The server checks only the shape of a name or handle, so an address of a group or session that does not exist still loads and the page says so. Any other address answers 404 with a page that links back to Chat (under `/api/`, a JSON error). The documents and files hold no data and need no sign-in. The browser keeps them and asks each time whether they changed (`ETag`, `Cache-Control: no-cache`); answers under `/api/` are never kept.

## install

`murmur install <claude|codex|gemini|zcode|opencode|hummin>`. See [Getting started](../getting-started.md#install-into-a-cli) for exactly what each writes.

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
| `hook <event> [--client <cli>]` | Run one hook. Events: `session-start`, `prompt`, `stop`, `session-end`, and three that print nothing: `stop-failure` when an error ended Claude Code's turn, and `ask` and `answered` around its question window. Clients: `claude` (default), `codex`, `gemini`, `zcode`. |
| `send <targets> <body...>` | Send a message. |
| `reply <id> <body...>` | Reply into a thread. |
| `name <handle>` | Rename the agent session this runs in. |
| `slash [args...]` | The `/murmur` backing (args or stdin); bare prints usage, peers and groups. |
| `prune` | Remove peers nothing refers to; prints the removed handles, or `nothing to prune`. |
| `status` | List peers with presence and unread counts. |
| `file <id>` | Say where a file of a message is, fetching it on another machine. See [file](#file). |
| `thread [<id>]` | Read a thread; with no id, list the most recent threads. |
| `groups` | Manage groups. |
| `dashboard [--port N] [--no-open]` | Serve the owner's web dashboard at one address (default port 7787) and open it, signed in. |
| `dashboard --code` | Print a code that signs another browser in. |
| `dashboard --at-login on\|off` | Start the dashboard with the computer, or stop doing so. |
| `export <what>` | Write a conversation, a table or everything to files. See [export](#export). |
| `handoff [<session>]` | Write the page from which a fresh session goes on. See [handoff](#handoff). |
| `install <cli>` | Wire murmur into a CLI: `claude`, `codex`, `gemini`, `zcode`, `opencode`, `hummin`. |

## send

```
murmur send <targets> <body...> [--as <handle>] [--mode <mode>] [--refs <a,b>] [--thread <id>] [--topic <name>] [--file <path>]
```

| Flag | Meaning |
| --- | --- |
| `--as <handle>` | Speak as this handle (scripted agents). Must match `^[a-z0-9][a-z0-9-]{1,47}$` (up to 48 characters). |
| `--mode push\|notify\|silent` | Delivery mode; default `push`. |
| `--refs <a,b>` | Comma-separated references (paths, commits, URLs). |
| `--thread <id>` | Add to an existing thread (non-negative integer). |
| `--topic <name>` | Go on in your group's thread of this name, or start it. Not with `--thread`. |
| `--file <path>` | Send this file with the message; up to 5 times. At most 10 MB a file. |

`<targets>` are handles and groups; `@name` is always a group. Without `--as`, a command run inside an agent session speaks as that session; from a plain terminal it speaks as the owner.

## reply

```
murmur reply <message id> <body...> [--as <handle>] [--verdict agree|disagree|info|choice] [--refs <a,b>] [--to <a,b>] [--file <path>]
```

The reply goes to whoever asked. `--to` adds others (handles and groups, as in `send`) and wakes them; the command then prints a `to: a, b` line naming everyone who got it.

`--file` is as for `send`. Before a text file is uploaded it is checked for what looks like a key. At a terminal the command names the line, never the value, and asks `Send it anyway? [y/N]`. Without a terminal it refuses and says that the owner can send the file. A broker from before files refuses `--file`, and `murmur file`, with `This broker is older than files. Restart the broker.`

## file

```
murmur file <id>
```

Prints the path of a file a message names (`f12` or `12`). On the broker's machine that is `<home>/files/<sha256><ext>`. In a remote hub home it fetches the file, checks it, keeps it as `<home>/fetched/<sha256><ext>` (folder 0700, file 0600) and prints that path. A fetched copy goes 7 days after it was last fetched; old ones are cleared when the command fetches, and when a session starts on that machine.

## name

```
murmur name <handle>
```

Renames the agent session the command runs in; messages, deliveries and groups are kept, and the session's live connections follow. An explicit name pins the handle, so a Claude session's title no longer renames it.

## entire

```
murmur entire [--json]
murmur entire setup
murmur entire off
murmur entire held
murmur entire compare [--days N] [--json]
```

Shows how this computer records its Claude Code sessions with Entire, lets murmur record them, and compares Entire's checkpoints with what murmur would pass on. Claude Code sessions only.

`murmur entire` prints the mode, the version of Entire and one line for each repository: whether Entire is on and with which settings, with Entire on where checkpoints go and automatic, manual or no upload, whether Entire's Git hooks are there, who records the project, and since when a picked repository is counted. It shows the picked repositories, else those of the current folder. For a picked repository it also shows the last upload (how many checkpoints waited, were uploaded, changed, failed and are held, with the kinds and the reason when something stopped it) and the last event that did not reach Entire. It names the sessions over the size limit (`limitMb` in `entire.json`, 100 MB unless set) and, in the mode `off`, the files that could not be put back.

`setup`, `off` and `held` want a terminal and refuse inside an agent's session. `setup` and `held` also want a running broker (`murmur serve --daemon`), which is what tells an agent's session from you. `off` works without one.

### setup

`setup` asks first: `compare` or `record`. Then it lists the folders above repositories in which sessions of this computer run, then the repositories, numbered through, those with the most sessions first. A repository that only lies in such a folder is left out when it has no commit on this computer or its name starts with a dot. It takes numbers (for example `1 3`), `all` or `none`. The answer replaces what was picked before, and `none` changes nothing. A folder stands for every repository directly in it, and the whole conversation goes into each of them. `all` takes every repository and no folder, and names the folders it left out: a session started above a repository is only covered through its folder.

With `record` it then asks for each repository where its checkpoints go. Enter keeps what there is, else `here`.

| Place | Where the checkpoints go |
| --- | --- |
| `here` | They stay on this computer. |
| `private` | To the repository you name, as `github:owner/name` or `gitlab:owner/name`, which must not be public. |
| `code` | To `origin`, when no push address of it is public. |
| `as-is` | Entire is set up there by somebody else: murmur changes and uploads nothing. No other place is offered. |

Whether a place is public is asked of the Git host: first as a stranger, then with your own Git login. A place that cannot be told is refused.

It also asks whether the setup is only for you or for the whole project. For you it writes `.entire/settings.local.json`, the line `.entire/` in `.git/info/exclude`, Entire's manual upload policy and Entire's Git hooks. For the whole project it writes `.claude/settings.json`, `.entire/settings.json`, `.entire/.gitignore` and `.entire/settings.local.json`, and turns Entire's automatic upload off for everybody else. A repository whose Git hooks lie elsewhere than in its own hooks folder is refused unless Entire is in them already (for the whole project always).

Last come your own words that must never be in a checkpoint, one on a line, at least 3 characters each (spaces around it not counted). Only their number is shown. An empty first line keeps them, `none` takes them out. They go into `custom_redactions` of `~/.config/entire/settings.json`. Then `setup` lists what it will write and asks once.

A repository that is no longer picked is taken back, and one whose place changes is taken back and set up anew. When one repository fails, the others stay set up, the reason is shown, that one is not picked and the command ends with 1. Choosing `compare` leaves what is set up standing.

### What record does

The hook of a Claude Code session passes session start, prompt, stop and session end on to Entire for the picked repositories, unless a hook of Entire's own records the project already. **A turn waits for Entire**: up to 10 s at a session start and a prompt, 30 s at a stop. Entire's output is thrown away, so recording adds nothing to the session's context. A session end is passed on in a process of its own.

After a stop (with a `private` or `code` repository) and after a session end, murmur uploads in the background: one upload at a time, at most every 10 minutes for a repository (not counted after a session end), 2 minutes in total. It uploads a checkpoint only when all of this holds:

- Entire would send it to the place that was picked, and that place is not public now. Both are asked again right before the upload, and so are your setup and your words. When something changed, nothing is uploaded.
- Every file of every version of it, the names of these files, and the messages of these commits hold no private key, no token of a known shape, no password in an address and none of your words.
- Every file is text and no larger than 256 MB.

A key, token or password counts as harmless when it already stands in a text file of the origin's default branch, or when you passed it with `held`. Your Git name in the author line of a commit is not looked at, only the message. Your words are not looked for in the data of pictures and other files a session read, in Claude's signatures and in its ids: these are random letters, where a short word stands by chance. A checkpoint that cannot be read is held alone, and the others still go. Whatever cannot be read or told holds back.

### held

`held` shows each value that holds a checkpoint back: its repository, checkpoint, kind, first four characters and length, and asks `pass it? yes / no`. A passed value is kept only as a salted hash. A word of your own list is shown as `one of your words`, without its characters, and can never be passed.

### off

`off` first sets the mode `off`, then takes back what murmur wrote: files that are as murmur left them get their old content back, in changed JSON files only murmur's keys go back, and a Git hook that changed since is named with the lines to remove. What cannot be put back is named and the command ends with 1. Checkpoints already made stay.

### Limits

- File names are not filtered by Entire. Only murmur's look before an upload reads them.
- Entire's own filter looks for one of your words only as you typed it. A text that stores an accent as a sign of its own keeps the word in the checkpoint on this computer; murmur finds it before an upload and does not upload that checkpoint. It can never be passed, as any of your words.
- After a setup that was killed half way, an edit made before taking back is overwritten in a file that carries Entire's marker.
- Where `.entire/` was there before, Entire's own `.gitignore` can show up in it after `off`.

### compare

In the mode `compare`, the hook of a Claude Code session notes each session start, prompt, stop and session end for the picked repositories in a file for each day in the murmur home. Files older than 30 days are removed at a session start. The hook's answer does not change, no Entire process is started and no other file is written.

`compare` reads the commits of the picked repositories of the last `N` days (default 7, at most 30), counted no earlier than the day the repository was picked or the mode last changed, and the checkpoints of Entire 0.13 and 0.14 they name. For each commit and Claude Code session it says whether murmur noted a prompt or stop of that session before the commit. It lists those murmur would have missed, and the sessions murmur noted during a commit that no checkpoint names. Work from before compare went on (a turn that was under way, or a commit renewed since by a rebase or an amend), and sessions of projects with Entire's own hooks, are counted apart, as are commits of another computer: their checkpoint, or the transcript of a session murmur noted nothing of, is not on this one.

## work

`murmur work` is internal: the stop hook starts it in the background to find the commits the broker asks for. You never type it.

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

Outside an agent's session, a thread that has a title from the [assistant](../dashboard.md#let-the-assistant-name-threads) shows that title in the list, followed by ` | ` and the thread's name where it has one, in place of the opening first line. Inside an agent's session the list is as before.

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
murmur groups about <name> [--description <text>] [--note <text>]
```

`starters` sets who starts threads in a group: with `owner`, only the owner. It is the owner's to run: inside an agent's session it is refused.

`about` sets what a group is for (one line, at most 160 characters) and a note to its members (at most 500); an empty string clears. Changing them is the owner's. Without a flag it prints both. `list` shows the description in round brackets after the members.

## slash

`murmur slash [args...]` takes the message as arguments, or on stdin with `--stdin` (the installed command files use a quoted heredoc). `--claude-escaped` turns Claude Code's `\!` back into `!`. Always speaks as the owner, and records the agent session it was typed in (the nearest live session among the command's ancestors) as `via`; from a plain terminal `via` is empty. Usage line: `/murmur <group | handle[,more]> <message>   (sent as you, via the session you type it in; run bare like this for peers and groups)`.

## export

```
murmur export thread <id> | group <name> | session <handle> | search <words>
murmur export usage | health | sessions | groups | map | all
              [--as html|json|csv|svg] [--out <file or folder>] [--no-paths]
```

Reads from the broker and writes files. Nothing is sent anywhere. It speaks as the session it runs in, so what only the owner may read is refused inside an agent's session with the broker's words, and no file is left.

| What | Holds | `--as` |
| --- | --- | --- |
| `thread <id>` | The whole conversation: every part of a chain of threads, and the titles of the threads that began inside it, and its commits. | `html`, `json` |
| `group <name>` | Details, members, decisions, threads (with who each waits for, which groups it asked and the thread it began in) and every conversation of the group, the threads that began inside one included. Owner only. | `html`, `json` |
| `session <handle>` | Details, what waits for its answer (newest first, by the rule of the `waiting` filter), groups and threads of one session. Inside an agent's session the part about another session's waiting messages has no rows and says that only the owner can read it. | `html`, `json` |
| `search <words>` | Every message found, newest first, with its whole text. Owner only. | `html`, `csv`, `json` |
| `usage` | Usage numbers, murmur or SendMessage, tokens per day and per session, and the charts of the Usage page, over all that was counted. Owner only. | `html`, `json`, `csv`, `svg` |
| `health` | Health numbers, who is waiting, what is not delivered, who is close to a limit, what was refused, who wrote to whom, and the machines. Owner only. | `html`, `json`, `csv` |
| `sessions`, `groups` | The sessions; the groups and their members. | `html`, `json`, `csv` |
| `map` | Who wrote with whom (`Map pairs`) and what each session sent (`Map sessions`), as tables. CSV is one file for each. Owner only. The drawing (SVG or PNG), and PNG of any chart, come from the [dashboard's export buttons](../dashboard.md#export). | `html`, `json`, `csv` |
| `all` | Into one folder: `index.html` (every conversation with its title, group, number of messages, last message and links to its two files), one HTML and one JSON file per conversation, and the tables of `sessions`, `groups`, `usage`, `health` and `map` as CSV and JSON. Owner only. | none |

`thread`, `group`, `session` and `all` add a `Commits` table when **Commits** is on and there are commits: repository, hash, title, time, branch, files, files changed, sessions, threads (those that name the commit), made during threads (the others), agreed, disagreed, new tokens, tokens from cache, earlier versions and checkpoint, and `Stayed open` and `Tried and dropped` where something was asked. With `--no-paths` it leaves out file names, checkpoints and repository names without an owner. An export asks no model anything.

Without `--as` the format is `html`. A file is named `murmur-<what>-<date>.<ext>` (`a-z`, `0-9` and `-`, at most 80 characters, the date in your time zone) and written into the current directory. Every path written is printed.

`--out` names the file, or an existing folder to write into. Where there are several files (CSV of several tables, SVG) it names a folder. For `all` it names the folder, which must not exist or be empty; the default is `murmur-all-<date>`. Nothing is ever overwritten: all names are checked before the first file is written, and when writing fails the files of that run are removed. Files are readable by you alone (0600, folders 0700).

`--no-paths` leaves out folders, session ids and machine names, also from file names. Text inside messages is not changed, and neither are names and handles, also a handle made from a folder name.

### HTML

One file that opens from disk without a network: no script, and a content policy that allows its own style only. Numbers have their thousands separated, ids of messages and threads do not. The chart of the days has a column a day, the oldest left; below 600 px of width a chart is rows of bars instead, and paper gets the wide one. A table is a stack of cards below 680 px of width, and one of more than eight columns below 1,200 px and on paper. A table says `not reported` for tokens, a model or a client that nobody reported, and leaves a cell without a value empty. The page follows your system's light or dark setting and prints. A message shows its text as the dashboard does, and links to another message of the same file.

### CSV

One table per file, RFC 4180 with a byte order mark and one header row. Numbers are unformatted and times are ISO 8601 in your time zone. An empty cell means there is no value, or that nobody reported one. A text cell that a spreadsheet would run (it begins with `=`, `+`, `-`, `@`, a tab or a carriage return) gets a leading `'`.

### JSON

```json
{ "murmur": "<version>", "format": 1, "madeAt": "2026-12-25T10:00:00.000+01:00", "title": "<title>", "parts": [] }
```

Message text is exactly as stored. `null` means there is no value (a message without a kind, a thread without a group), or that nobody reported one (tokens, a model, a client). Times are ISO 8601 in your time zone. Each part has a `kind` and a `title`:

| `kind` | Fields |
| --- | --- |
| `sheet` | `columns`, each with `name` and `type` (`text`, `number`, `id`, `day`, `time`, `file`); `rows`, one array per row in column order; `note` when the list is cut or qualified. |
| `talk` | One conversation. `threads`, oldest part first, each with its `messages`: `threadId`, `latestSeq`, `name`, `state`, `stateAt`, `stateBy`, `archived`, `group`, `parent`, and where they apply `continues`, `continuedBy`, `left`, `writers`. A message has `id`, `threadId`, `seq`, `sender`, `createdAt`, `body`, `firstLine`, `truncated`, `kind`, `verdict`, `isReply`, `inReplyTo`, `supersedes`, `references`, `groups`, `via`, `deliveries` (`recipient`, `state`), and where they apply `owner` and `everyone`. `names` (handle to shown name), `groups` and `tags` say what `@` in a body reaches; `subthreads` lists the threads that began inside (`threadId`, `title`); `replaced` maps a message id to the id of the message that replaced it. |
| `chart` | `svg`, the drawing as text, 880 wide, and `note` where there is one. |

## handoff

```
murmur handoff [<session> | thread <id> | group <name>] [--days <1-30>] [--out <file>]
```

One Markdown page of at most 12,000 characters, from which a fresh session of any CLI goes on. No model writes it and it costs no tokens to make. Without a name inside an agent's session it is about that session. It is printed, or with `--out` written to one new file that you alone can read (0600), whose path is printed; a file that is there already stays as it is and the command ends with 1. Without `--days` it goes 2 days back from the last message of the group, or from the last one the session wrote itself, and holds a thread whole. A broker older than this command has to be restarted first, and the command says so.

The page of a session, in this order:

| Section | Holds |
| --- | --- |
| Head | Name, role, groups, folder, computer and period |
| How to go on | How to take the name over (only when the session is offline), read a message and search |
| Pages it wrote last | Up to 5 Markdown files it wrote or edited in the period, also with a shell command, that still exist, newest first; a path over 120 characters is only counted |
| Last asked of it | The first line, up to 150 characters, of the 3 newest messages of the kind `action` that others sent it, answered or not. The newest one that is no reply always stands there: it began the work |
| Its last messages | The first line, up to 150 characters, of its 7 newest messages on murmur that are no question. Left out when Last said shows its messages |
| Last said | What its last turns ended with, newest first, 900 characters each. Without a transcript here: its newest messages on murmur |
| Its own notes | From its newest compaction summary in the period, what stands under "Pending Tasks". Without that heading there are none |
| From the owner | Their messages in these threads and what they typed into the session or picked in a question window, newest first, up to 300 characters each. A reply under 60 characters comes with the question before it |
| Decisions | Current messages of the kinds `decision` and `pivot`, the start of each |
| Open | What waits for the session and what it waits for: the newest of each and the oldest, 6 a side |
| Who does what | Up to 5 others who wrote in these threads |
| Threads | Up to 5 threads, the one with the newest message first |
| Where the work stands | Worktrees with a commit in the period: branch, the 2 newest commits, up to 3 uncommitted files, in at most 900 characters |

When all of this is too much for one page, in this order and only as far as needed: Last said and Its own notes go down from 3,000 to 2,000 characters each, Open shows 4 a side and Decisions keep 450 instead of 900 characters, From the owner goes down from 2,000 to 1,500, and Last said and Its own notes go down further. What is then left goes to From the owner, to Last said, whose last text may be cut, and to Decisions.

The page of a thread or a group has none of Pages it wrote last, Last asked of it, Its last messages, Last said and Its own notes. After How to go on it has Last messages instead: the first line, up to 150 characters, of the 8 newest messages, without the owner's and without decisions, which stand in their own sections. It holds up to 3,500 characters of the owner's words, at least 2,000 of Decisions when there are that many, up to 8 entries in Who does what, Threads and Files named (the paths that the messages name and that exist, last named first), and 1,500 characters of Where the work stands, with up to 5 commits and 10 files of a worktree.

A cut section says how many are missing. A section with nothing in it is left out, except Open, which says `Nothing unread waits.` Text of others is one line each, without control characters and without what looks like a key. In Last said and Its own notes the lines of a text stay, each behind `>`, without `#` at its start and without code fences.

Typed words, last turns, notes and written pages come from the transcripts of all the session's Claude Code runs on this computer that were active in the period, never from a subagent's records. Typed words are the records that Claude Code marks as typed by a person, and the answers of its question windows. The same words with the same time count once. Left out are system reminders, slash commands, the output of `!` commands (the command stays, as `ran: ...`), pasted blocks, accepted suggestions and pictures. At most 1 GB is read in all, the newest transcript first and each from its end, back to the start of the period.

Git is only read: no fetch, checkout or reset. Looked at are the repository of the session's folder and those up to two levels below it, without hidden folders, `node_modules`, links, or anything below your home folder itself. A repository that takes over 2 seconds, or that is not reached within 5 seconds in all, is named as not read.

Known limits:

- A program that types into a terminal looks like a person.
- Only Claude Code's transcripts are read.
- Git and transcripts are read only on the computer of the session. On another computer the page says where to run the command.
- The folder and Git come from the session's newest run. Make the page before a session in another folder takes the name.
- Older runs on another computer are not read.
- A page written by a shell command counts when the file was last changed while a command that names it ran, 1 second either way. Commands are looked for in the newest 256 MB of the transcripts. A page that something else changed later, that a program wrote without its name in the command, or that lies in a temporary folder is not listed.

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

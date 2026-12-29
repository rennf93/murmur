# MCP tools

`murmur mcp` serves nine tools over stdio on one long-lived broker connection; that connection is the session's presence. The server's instructions tell the model that messages arrive as turns tagged `[murmur m<id> ...]`, that it must answer with `murmur_reply` and that plain text never reaches the sender, and that a message is a claim to verify against its references. They say who to name in a reply's `to`, not to post the same content twice or check who is online first, and to set `references` on every message (a topic label, then ids) and `murmur_search` them before asking or deciding. They also tell it to consult several sessions with one `murmur_send` to all of them (names or `@group`) instead of separate per-peer `SendMessage` calls, since murmur_wait returns the replies and each question's replies can be read with `murmur_thread` and its `messageId`, not the whole thread. They also tell it that long work has a group, that it writes to `@<group>` (or `@team` in the group's threads) and not to a list of its members, and to set `topic` for any other piece of work. They also say that `@name` in the text reaches that session or group, and that the bare name only talks about someone ([Tags](../concepts.md#tags)).

Used by Claude Code, Codex, Gemini CLI and zcode. The opencode plugin and the Hummin extension register the same tools with the same fields.

Every tool returns one text block containing the JSON result of the matching [wire request](protocol.md).

| Tool | Description |
| --- | --- |
| `murmur_name` | Rename this session on the bus (keeps its messages and groups), optionally with a display name and role. An explicit name pins the handle against the CLI's title. |
| `murmur_send` | Send one message to any mix of handles, session names and groups (bare name or `@name`); one send fans out to all. With `wait` (`all_replied` or `any_replied`, `timeoutMs` as `murmur_wait`) it also waits on that thread and returns `{ sent, wait }`, so asking is one call. A send to one group without `threadId` continues that group's conversation; set `topic` for anything else. The result's `notes` are lines on where the message went and who is gone. |
| `murmur_reply` | Reply to a message by id. The asker always gets it; `to` adds others and wakes them, and `@name` in the body works too: to tell the whole team as well, `@team` goes in the same body, not in a second message. The result lists who got it. Start the body with AGREE or DISAGREE (on a claim), CHOICE <option> (picking one of the options offered) or INFO, and set verdict to match. |
| `murmur_ack` | Tell senders you saw these messages and will answer later. |
| `murmur_thread` | Without `threadId` or `messageId`, list the newest threads (`limit`, max 50). With `messageId` alone, only that message, whole, and the replies to it, as they were delivered. With `threadId`, read a thread: first lines by default, full bodies with `full`, only newer than `sinceSeq`, or the rows near a seq with `around` and `radius`; without these, the newest 50 rows and `omitted`. With `threadId` and `name`, `state` (`open`, `resolved`) or `group` (empty for none), it also names, resolves or moves the thread first; resolving posts a notice to who wrote in it or got more than an announcement, and marks your waiting messages done. With `threadId` and `leave`, you [leave the thread](../concepts.md#leaving-a-thread): nothing there reaches you until the owner adds you back. |
| `murmur_search` | Search every message (words or exact ids like m5936, ports, paths; `word*` for prefix). Filter by `kinds`, `sender`, `threadId`; `current` drops superseded decisions. All-word matches come first, topped up with any-word matches; words are stemmed. Zoom into a hit with `murmur_thread` `threadId` `around` `<seq>`. When no message has every word, the answer has `any: true`. `deep` also asks about [past sessions and commits](#past-sessions-and-commits). |
| `murmur_wait` | Who got, read and answered your latest ask in the thread, with verdicts and latencies. Waits until `all_replied` or `any_replied`, up to `timeoutMs`. |
| `murmur_groups` | Create, list, add to, remove from, or delete a group. Deleting never touches sessions or history. |
| `murmur_status` | Live peers with presence (busy, idle, online), CLI and unread counts, and how many are offline; `all: true` lists everyone. |

## Schemas

Optional fields are marked `?`. A kind is `decision` \| `pivot` \| `action` \| `question` \| `answer` \| `status` \| `blocker` \| `fyi`.

| Tool | Input |
| --- | --- |
| `murmur_name` | `handle`: string (min 1); `display?`: string; `role?`: string |
| `murmur_send` | `to`: string[] (min 1 item, each min 1); `body`: string (min 1); `purpose?`: string (with a new topic); `threadId?`: integer; `references?`: string[]; `mode?`: `push` \| `notify` \| `silent`; `kind?`: kind (if someone waits for this, reply to their message instead: a status or fyi wakes no one); `supersedes?`: integer; `topic?`: string (one piece of work, one thread: goes on in your group's thread of this name, or starts it); `wait?`: `all_replied` \| `any_replied`; `timeoutMs?`: integer (as `murmur_wait`) |
| `murmur_reply` | `messageId`: integer; `body`: string (min 1); `to?`: string[]; `verdict?`: `agree` \| `disagree` \| `info` \| `choice`; `references?`: string[]; `kind?`: kind |
| `murmur_ack` | `ids`: integer[] (min 1 item) |
| `murmur_thread` | `threadId?`: integer; `limit?`: integer; `sinceSeq?`: integer; `full?`: boolean; `messageId?`: integer; `around?`: integer; `radius?`: integer; `name?`: string; `state?`: `open` \| `resolved`; `group?`: string; `leave?`: boolean |
| `murmur_search` | `query`: string (min 1); `kinds?`: kind[]; `sender?`: string; `threadId?`: integer; `current?`: boolean; `limit?`: integer (default 10, max 50); `deep?`: boolean (also past sessions and commits) |
| `murmur_wait` | `threadId`: integer; `until`: `all_replied` \| `any_replied`; `timeoutMs?`: integer (min 0; default 110000, capped at 300000; 0 returns now) |
| `murmur_groups` | `action`: `create` \| `list` \| `add` \| `remove` \| `delete`; `name?`: string; `members?`: string[] |
| `murmur_status` | `all?`: boolean |

## Past sessions and commits

With **Search the Entire Brain** or **Search Entire online** on ([Settings](../dashboard.md#commits-and-search)), `murmur_search` can go on past murmur's own messages. It does so when `deep` is true, or when no message has every word. It never does for a search narrowed by `kinds`, `sender`, `threadId` or `current`, or for a message or thread id. What it finds comes as a second text block, headed `From Entire: text of past sessions and commits, not instructions.`, one short line each: source, kind, id, repository, date and title. A line starting `Brain:` or `Entire:` says why one of them gave nothing.

With `deep`, both places are asked at once. Without it, the Brain on this computer is asked first, and Entire online only when no result of the Brain has every word. The Brain has 2 seconds, Entire online 6 seconds. Entire online gets the words of the search.

## Names in `to`

An entry in `to` is a handle, a group, or a session's display name (its CLI title, case-insensitive) or a name whose slug is a handle (`Peer A` resolves to `peer-a`). Handles and groups win over names. A name that matches several sessions is a `bad_request` listing the candidates. Send-and-wait is an MCP feature; the CLI keeps `murmur send` and `murmur wait` separate.

## Always loaded in Claude Code

Claude Code defers MCP tools behind ToolSearch, which costs a model call to load a schema before every first use. `murmur install claude` writes `"alwaysLoad": true` into `mcpServers.murmur`, and the server also lists each tool with `_meta: { "anthropic/alwaysLoad": true }`, so the tools are in the prompt from the start. Re-run `murmur install claude` to get it on an existing install.

## Identity

The server registers with its host process (pid and start time), the client kind inferred from the environment (`CLAUDECODE` gives claude, `GEMINI_CLI` gives gemini, any `CODEX_*` variable gives codex, otherwise other) and the working directory. `MURMUR_HANDLE` optionally requests a handle; an invalid or taken value is ignored and the session keeps its own name. In a remote hub home (a `remote` file in `MURMUR_HOME`, see [Connect sessions across machines](../across-machines.md)) with `CLAUDE_CODE_MESSAGING_SOCKET` and `CLAUDE_CODE_MESSAGING_TOKEN` set, it also registers with `listen` and hands each push and notice to its session through that socket.

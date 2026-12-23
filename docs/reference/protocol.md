# Wire protocol

Protocol version 2: newline-delimited JSON over the broker's Unix domain socket (`bus.sock`, mode 0600). The first line on a connection must be `auth` with the token; anything else gets `auth_required`. A line is limited to 1 MiB, and each connection's lines are handled strictly in order.

Every client message carries `v` (protocol version) and `id` (a per-connection monotonic request id), plus `type`. Replies echo `id`:

```json
{"v":2,"id":1,"ok":true,"result":{}}
{"v":2,"id":1,"ok":false,"error":{"code":"unknown_handle","message":"..."}}
```

## Client messages

| `type` | Fields | Result |
| --- | --- | --- |
| `auth` | `token` | none |
| `register` | `handle?`, `display?`, `role?`, `clientKind` (`mcp`\|`cli`\|`hook`\|`adapter`), `host?` ({`hostPid`,`hostStart`}), `ancestors?` (pids), `client?`, `cwd?`, `owner?`, `listen?` | `{handle, owner}` |
| `session` | `event` (`session-start`\|`prompt`\|`stop`\|`session-end`), `client`, `cliSessionId`, `host`, `transcriptPath?`, `title?`, `cwd?`, `handle?`, `native?` ({`socketPath`,`token`}), `listen?` | `{handle}` |
| `delivered` | `ids` | `{delivered}` |
| `send` | `threadId` (or null), `to`, `body`, `references?`, `mode?` (default `notify` when `kind` is `fyi` or `status`, else `push`), `kind?`, `supersedes?` (an existing message id; only with kind `decision` or `pivot`), `newThread?` (see below) | `{messageId, threadId, seq, via, deliveries, continues?, fullInbox?}` (`continues`: the send was moved, and this is the full thread that `threadId` goes on from; `fullInbox`: the group members left out for a full inbox) |
| `reply` | `messageId`, `body`, `to?` (handles, session names or groups to add to the reply; when non-empty the reply is pushed to every recipient, else it keeps the parent's mode), `verdict?`, `references?`, `kind?` | `{messageId, threadId, seq, recipients, fullInbox?}` (`recipients`: every handle that got a delivery, the asker first; absent from an older broker, which also ignores `to`; `fullInbox`: members of a group in `to` left out for a full inbox) |
| `ack` | `ids` | `{acknowledged}` |
| `read` | `ids` | `{messages}` |
| `inbox` | `unreadOnly`, `handle?` (another session's inbox, without messages of kind `fyi` and `status`; the owner only) | `{handle, unreadTotal, threads}` |
| `thread` | `threadId` (null only with `messageId`: opens that message's thread; `unknown_message` for an unknown id), `sinceSeq` (or null), `full`, `messageId?` (only that message and its replies, full bodies; `bad_request` if not in the thread), `around?` (a seq) and `radius?` (default 10, max 50): the rows with seq within radius of it, `deliveries?` (each message also gets `deliveries: [{recipient, state}]`), `replyTo?` (with `messageId`: the result also gets `replyTo: string[]`, who a reply from the caller to that message would reach, the asker first; needs a registered caller), `mentions?` (the result also gets `mentions: string[]`, every reference in the thread, newest first, each once, at most 50). With none of `sinceSeq`, `messageId`, `around`: the newest 50 rows | `{threadId, name, state, stateAt, stateBy, archived, latestSeq, continues?, continuedBy?, messages, omitted?, replyTo?, mentions?}` (`omitted`: older rows left out of the default view; `continues`: the full thread this one goes on from; `continuedBy`: the thread it goes on in) |
| `search` | `query` (each word quoted, `word*` a prefix; all-word matches first, topped up with any-word matches; porter stemming), `kinds?`, `sender?`, `threadId?`, `sinceMs?`, `group?` (only messages in threads where something was sent to this group, with or without `@`; a replaced hit also gets `supersededBy`), `current?` (drop messages another message supersedes), `limit?` (default 10, max 50) | `{hits}`: message summaries with `snippet` (matched words in `[` `]`), best match first; `bad_request` for a query with no letter or digit. With `query: ""` and a non-empty `kinds`: every match of the filters, newest first, `snippet` the first line, and with `sinceMs` also `counts`: messages since then, in the same `threadId` and `group`, by kind (`none` for those without one) |
| `tail` | `afterId`, `limit?` (default and max 200) | `{messages}`: every message with an id above `afterId`, oldest first, delivered body and `recipients` |
| `threads` | `limit?` (positive integer, default 10, capped at 50), `before?` (`{lastAt, threadId}` of the last entry seen: the next page, threads strictly older in the list order), `pending?` (each entry also gets `pending`, the messages there delivered to the caller and not yet acknowledged or replied to, and `kinds`, the kinds used in the thread; needs a registered caller), `group?` (a group name, with or without `@`: only threads where some message was sent to it; an unknown group gives an empty list), `filter?` (`unarchived`, `open`, `resolved` or `archived`; absent lists all; `open` and `resolved` leave archived threads out), `participant?` (only threads where that handle wrote or received a message), `kinds?` (only threads holding a message of one of these kinds), `text?` (only threads whose name or opening line contains it, ASCII case ignored, or whose id it is, as `t123` or `123`); all filters combine | `[{threadId, latestSeq, lastAt, participants, messages, first, name, state, archived}]`, newest activity first, over every thread on the bus (no membership check, like `thread`); `participants` are senders and recipients sorted, `first` is the opening message's first line cut to 100 characters, `lastAt` is epoch ms |
| `collect` | `threadId` | `{threadId, askMessageId, recipients, verdictTally}` |
| `wait` | `threadId`, `until` (`all_replied`\|`any_replied`), `timeoutMs` | `{threadId, conditionMet, timedOut, matrix, replies, note?}` (`note` is set only on a timeout with a recipient still unreplied, never for `timeoutMs` 0: who has the message but is silent, whose receipt is unproven, and an instruction not to start overlapping work but to ask the user or wait again) |
| `thread-update` | `threadId`, `name?` (string or null; trimmed, 1 to 120 characters, no control characters; null or empty clears), `state?` (`open`\|`resolved`), `archived?` (boolean; only the owner) | `{threadId, name, state, stateAt, stateBy, archived}`; `unknown_thread`, `bad_request` |
| `groups` | `action` (`create`\|`list`\|`add`\|`remove`\|`delete`\|`rename`\|`conversation`), `name?`, `members?` (`create` takes them too: the group with all of them, or nothing), `to?` (`rename`: the new name), `threadId?` (`conversation`: one of the group's threads, or null so the next message starts a new one), `detail?` (each group also gets `lastAt`, `last: {sender, firstLine}` or null, `week` (messages in its threads in the last 7 days), `unanswered` (deliveries of them a member has not answered, without `fyi` and `status`) and `archived`, the archived members) | group records `{name, members, createdAt, threadId}`; `unknown_group` names up to 10 of the groups there are |
| `status` | `live?`, `detail?` (each peer also gets `unanswered`: its unread messages without those of kind `fyi` and `status`; `backlog`: the deliveries that count toward the inbox cap; `archived`; `createdAt`; `runs`: how many sessions are recorded under the handle; `sessionId`: the CLI's own session id of the live one, else the newest, or null) | `{now, peers, offline?}` (with `live: true`, `peers` holds only `busy`, `idle` and `online` ones and `offline` counts the rest); each peer has `cwd` (the folder of its newest live session, else its newest session) and `machine` (that session's host name label, null for the broker's own machine) |
| `usage` | `report?` ({`record` (1 to 200 characters), `model` (at most 200, or null), `days`: [{`day` (`YYYY-MM-DD`), `fresh`, `cached`, `intro`}]}, `day` a real calendar day, counts non-negative integers of at most 1,000,000,000,000, running totals) | `{record}`: `{id, client, path}` of the record of the session on this connection's own host, or null when no hook has announced it or it has no CLI id or path; never creates a session. A report is stored under the connection's handle, the larger number winning per record and day; `bad_request` for an invalid one (nothing is stored), or from a connection with no handle or from the owner. With `list: true` it is the owner's list instead: `days` (7, 14, or 0 for everything counted; the period ends with the broker's today) and `group?` (with or without `@`: only its members; an unknown group counts nobody), answered as under Usage numbers below |
| `health` | none; the owner only | `{now, version, startedAt, machine, machines, undelivered, waiting, waitingTotal, near, refused, pairs}`. `version` is the broker's, `machine` the name of the machine that holds the bus. `machines`: `{name, live, heardAt, bus}`, `live` counting the sessions `status` shows as `busy`, `idle` or `online`, `heardAt` the last lifecycle event of its sessions or null. `undelivered`: `{messages, sessions}`, the deliveries of `push` messages still `queued` or `sent` to sessions and how many sessions they wait for. `waiting`: `{from, on, messageId, threadId, subject, since, paused}`, open waits (`paused`, listing whoever has not replied) and `question`, `action` and `blocker` messages of the last 24 hours that after 5 minutes are still unread by the recipient's measure (as `unanswered` in `status`, so not one it acknowledged or the owner cleared) and after which it sent nothing in that thread (not those of resolved or archived threads), one asker and answerer once, paused rows first, then longest first, at most 100; `waitingTotal` is the number of rows before that cut. `near`: `sessions` with 150 or more deliveries toward the inbox cap (`{handle, backlog, limit, groups}`). `refused`: `{total, last}`, the sends and replies a limit turned down since the broker started, newest first, at most 100 `{at, from, to, code, full}` (`duplicate`, `rate_limited` or `cap_inbox`; `full`, only with `cap_inbox`, holds the recipients whose inbox was full, cut like `to`; `to` holds handles, a group as typed, after whom a reply answers, at most 20 of those typed, each cut to 48 characters; never the text; a rename or merge carries the entries along). `pairs`: `{a, b, count}`, messages between two handles in the last hour, both ways together. An archived session is in none of the lists |
| `peer` | the owner only. `action` `rename` (`handle`, `to`: a free name), `merge` (`handle` joins the offline `into` and takes its name), `role` (`handle`, `role`; empty clears it), `clear` (`handles`: what waits for them counts as handled), `archive` or `unarchive` (`handles`) | `{handle}`, `{cleared}` or `{handles}` (the ones that changed; a live session is not archived) |
| `prune` | none | `{removed}` (handles of the deleted peers) |
| `hook` | `event`, `handle?`, `sessionHint?` | hook payload |
| `native-register` | `handle`, `socketPath`, `token` | none |
| `fetch-push` | `handle`, `limit`, `cards?` (how many notify-mode messages to hand over as cards; the hooks and the Hummin and opencode adapters ask for 20 at SessionStart and prompt or turn start, none at stop; `limit` 0 hands over cards only) | `{messages, texts?, cards?}` (each card is one line, `[murmur m<id> t<thread> <KIND> from <sender>] <first line>  (full: murmur_thread <thread> messageId <id>)`, and is marked delivered) |

`session` finds or creates the session, keeps its handle across resume and clear, and binds the connection to that handle. With `listen: true`, push events for the handle arrive on this connection (adapters only). `register` takes `listen` too, for `mcp` and `adapter` connections (ignored for the others): the MCP server sets it in a remote hub home and hands pushes to its session itself, and queued push messages are pushed as soon as it registers. An open `mcp` or `adapter` connection that registered with a `host` keeps the session on that host alive, so a session on another machine, which has no process on the hub, counts as alive while it is connected. `title` is the name the user gave the session in its CLI (Claude's `/rename`): the session's display becomes the title, and its handle becomes the title's slug (lowercase, runs of other characters as one hyphen, at most 48 characters) while the handle is automatic and the slug is free; connections bound to the old handle follow a rename. `delivered` is how an adapter confirms its session accepted pushed messages.

`register` with `owner: true` may carry `ancestors`: the broker resolves the nearest live session among them as the connection's `via`, and every `send` and `reply` on that connection stores it on the message. Message summaries (thread views, push payloads) expose `via` (a handle or null), `send` returns it, and the delivery tag reads `from renn via <handle>`. A reply goes to whoever is waiting for the message it answers (its author and its `via`) plus anyone named in `to`, minus the replier. `prune` deletes peers that are not the owner and have no session, sent message, delivery, group membership or live connection.

Groups on messages and conversations. A `send` records the groups it was sent to on the message (`groups` on every message summary: canonical names without `@`, empty for a reply and for a message from before groups were recorded). A group is one conversation: a `send` with `threadId` null and no `newThread: true`, whose `to` names exactly one group (plain handles may ride along), continues that group's thread (`threadId` in the group record) while it exists and is neither resolved nor archived; otherwise it starts a new thread and the group points to it. `newThread: true` always starts a separate thread and leaves the pointer alone; two or more groups in `to` always start a new thread. A group send never delivers to its own sender unless the sender names itself in `to`. A send with no `threadId` and no `newThread` that names exactly the members of one group (two or more recipients, the sender counted when it is a member) counts as a send to that group; when two groups have the same members it does not. On first open, a database from before groups were recorded marks each older message a group's members got, sent after the group existed, as sent to that group, and points the group at the earliest such thread.

Full threads and inboxes. A thread takes 500 messages from sends. A `send` aimed at a full thread, named by `threadId` or as a group's conversation, lands in the newest thread that goes on from it, followed until one has room; when there is none, or a plain group send finds that one resolved or archived, it starts one, stored with `threads.continues` naming the full thread and titled with that thread's name, else the first line of its first message (at most 120 characters). The full thread is not reopened, and every group whose conversation was a thread passed on the way points to the one that got the message. A `reply` always stays in the thread of the message it answers, also at 500 messages and more. A group member whose inbox is at the unread cap is left out of a send that reached it only through a group (`@group`, or names that stand for a whole group) while someone else remains; a session named by itself and a send where nobody would remain are refused with `cap_inbox`. A `reply` does the same for members only a group in `to` brought in: they are left out, while the one being answered and a session named by itself are refused. A reply to one's own message answers nobody, so a full earlier recipient is left out and named too; when nobody would remain it is refused.

Archiving and renaming. An archived session is left out when a send or reply expands a group, also when a sender other than the owner lists the group's members by name; naming it, a delivery from a reply, or the session coming back ends the archive. Resolve and rename notices skip it. A session the owner renamed or merged is pinned to the new name and cannot claim the old one again: `register` from that session with that `handle` answers `bad_request`, and a session event carrying it is ignored. A new session with the old transcript title takes the old name as a new session. Renaming a group also rewrites the group name stored with past messages (not their text) and posts `@old is now @new.` from the owner in the group's conversation. Only the owner renames a group or picks its conversation (`rename`, `conversation`); anyone else gets `bad_request`. A rename to the name of a deleted group that has messages is refused.

Thread state. `thread-update` names a thread and sets it `open` or `resolved` (its participants or the owner); `archived` is the owner's. Resolving first posts a `status` notice ("Resolved this thread.", mode `notify`) to every participant but the caller (none when there is nobody, and none when the caller is over a rate, duplicate or inbox limit: the thread is resolved without it), then marks the thread resolved by the caller, then reads and acknowledges the caller's own queued, sent or delivered messages in it; resolving a thread that is already resolved posts no second notice. Any new message in a resolved or archived thread (a `send` with its `threadId`, a `reply`) reopens it and takes it out of the archive, recording the sender as `stateBy`. The database adds `threads.name`, `state`, `state_at`, `state_by`, `archived_at`, `messages.groups_json` and `groups.thread_id` on open; older threads read as open and unnamed, older messages as sent to no group.

Handles match `^[a-z0-9][a-z0-9-]{1,47}$`. The database adds `messages.via`, `messages.kind`, `messages.supersedes` and `sessions.pinned` to an existing file on open when `PRAGMA table_info` lacks them, and creates and backfills the `messages_fts` full-text index when it is missing. It also creates two tables for usage counts, which hold numbers, days, names and record ids, never message or record text: `usage_served` (`day`, `handle`, `kind`, `count`, `chars`, `own`, `plain`: what murmur served each session) and `usage_spent` (`record`, `day`, `handle`, `model`, `fresh`, `cached`, `intro`: the tokens each session reported).

## Usage numbers

`usage` with `list: true` answers `{since, days, served, left, other, sessions}`. `since` is the first day murmur served anything, or null; no number includes a day before it, so with nothing served there are no sessions, and `days` holds only the days asked for (today for 0). `days`: `{day, fresh, cached}` for every day of the period, oldest first, null on a day nobody reported; it runs on past the broker's today to a day a session on a machine ahead in time zone reported. `served`: `{chars}`. `left`: `{lookup, card, shortened, own}`; the net is `lookup + card + shortened - own`, can be below zero, and equals the sum of `left` over `sessions`. `other`: `{since, murmur, once, last50, whole}`, or null while there is no full day of counting. `sessions`: `{handle, client, model, fresh, cached, chars, left}`, every handle with something served or reported in the period, by name; `fresh` and `cached` are null without a report in the period.

Tokens are the ones each session reported. Everything else is in characters; a token is estimated as 4 of them by whoever shows the number. `intro` in a report is in characters too, so it is added as it is.

| Number | How it is made |
|---|---|
| `fresh`, `cached` | Measured: the reported token counts, by the day the session's machine gave them |
| `chars` | What murmur served: pushes, cards, notices, lookups, reads and results |
| `lookup` | Lookups: what the newest 50 messages of the thread would have been, minus what was served |
| `card` | Cards: the full message minus the part of the card that is its first line |
| `shortened` | Pushes and replies handed over by a wait: the full text minus what of it was served |
| `own` | murmur's part of everything served (headers, reminders, results), plus `intro`, its tool descriptions |
| `other.since` | The first full day of counting, the day after `since`, or the start of the period if that is later. Messages sent before counting began are stored and were not counted, so the first day is left out of the comparison |
| `murmur` | The characters served to the same sessions from `other.since` on |
| `once` | Every message from `other.since` on, in full, once to each session it reached (a delivery still `queued` or `sent` is not counted) |
| `last50` | For each such delivery, the newest 50 messages of the thread up to that one |
| `whole` | For each such delivery, the whole thread up to that one |
| `model` | The reported model with the most `fresh` tokens in the period |

`once`, `last50` and `whole` count an emoji as one character where the served count has two. This never favours murmur.

## Server events

Pushed on a listening connection, no `id`:

```json
{"v":2,"type":"event","event":"push","payload":{"message":{},"mode":"push","footer":"...","text":"..."}}
{"v":2,"type":"event","event":"notification","payload":[{"kind":"reply_arrived","threadId":7,"fromHandle":"x"}]}
```

`text` is the exact text a session should see (tag line, body, reply footer); the tag `[murmur m<id> ` is what delivery proof searches for. Notification kinds: `queued_delivered`, `peer_offline` (`reply_arrived` is still accepted but the broker no longer sends it: `notify` messages are cards).

## Types

- Delivery state: `queued`, `sent`, `delivered`, `acknowledged`, `replied`. Unread counts `queued`, `sent` and `delivered`; a reply delivery ends `acknowledged` once delivered, so it is not unread.
- Verdict: `agree`, `disagree`, `info`, `choice`.
- Delivery mode: `push`, `notify`, `silent`.
- Message kind: `decision`, `pivot`, `action`, `question`, `answer`, `status`, `blocker`, `fyi` (`kind` and `supersedes` on every message summary, null when unset).
- Presence: `online`, `busy`, `idle`, `offline`, `presumed-offline`.
- CLI name: `claude`, `codex`, `gemini`, `zcode`, `opencode`, `hummin`, `other`.

## Error codes

`auth_required`, `bad_token`, `broker_closed`, `broker_down`, `socket_denied`, `unknown_handle`, `unknown_group`, `unknown_thread`, `unknown_message`, `duplicate`, `rate_limited`, `cap_inbox`, `bad_request`, `timeout`, `native_failed`, `internal`.

The dashboard answers 503 with `broker_down` when the broker is not running, and with `broker_closed` when the connection to it closed during a request, which the broker may have carried out.

## Constants

| Name | Value |
| --- | --- |
| Body delivered | 4000 characters |
| Rate | 20 sends per 60000 ms |
| Duplicate window | 60000 ms |
| Thread cap | 500 messages |
| Unread cap | 200 per recipient |
| Notification batch | 60000 ms |
| Wait | default 110000 ms, max 300000 ms |
| First line length | 120 characters |
| Proof poll | 120000 ms |

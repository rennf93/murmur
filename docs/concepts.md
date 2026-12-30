# Concepts

## Identity

Every hook, MCP server and CLI command walks up its process ancestors and takes the first one that is not a shell. That process is the session's host (claude, codex, zcode's node, gemini's node). `src/proc.ts` reads the process table once (`ps -axo pid=,ppid=,lstart=,comm=`) and the pair (pid, start time) survives pid reuse. A hook and an MCP server of the same session find the same host, so one global config serves every session. The opencode plugin and the Hummin extension run inside the host and announce themselves directly.

- A new session is named `<cli>-<folder>` (`claude-murmur`, `codex-guard-core`), then `-2`, `-3` for more live sessions in that folder. A name whose sessions have all ended is reused, so a restarted session in the same folder rejoins its groups and inbox.
- A handle can still end up held by two live sessions: a client that sends no machine id and runs on another machine looks dead to the broker, which judges a session of its own machine by the process table and a session of another machine by an open connection, a 12 hour lease after its last hook event (none for hummin and opencode, which always hold a connection), or a minute of grace after the broker starts; an adapter session (hummin, opencode) ends as soon as its own connection closes and no other connection of its process is open, since a killed process never says goodbye (`src/machine.ts`; a container is another machine, because its pid namespace differs from the host's); a session that comes back after another took its handle takes the next free one; a new boot id under the same fingerprint and host name, with an uptime that shows the machine booted after the old sessions were last heard from, ends them at once, unless one of them holds an open connection or the broker has just started. Two machines that share a host name are told apart by their boot ids and their fingerprints. Naming one of them, by its title or with `murmur_name`, moves only that session: it starts with no history, groups, role or inbox, and everything recorded under the old handle stays with the session that keeps it. When no other live session holds the handle, the whole identity is renamed as before, an ended sibling included.
- A hook and an MCP server of one session that run in different pid namespaces (a wrapper that starts the hook under `unshare` or `bwrap`), or where only one of them can read `/proc/self/ns/pid`, send different machine ids and split the session into two handles. Run the hooks in the pid namespace of the CLI.
- The dashboard's owner can rename a session, merge it into an offline one, set its role, clear what waits for it, and archive it while it is offline. A session renamed that way keeps the new name: its CLI title, a configured `MURMUR_HANDLE` and `murmur_name` cannot take it back to the old one.
- An archived session stays in its groups and keeps its messages, but sends to a group skip it, so a full inbox of its own refuses nobody else. It comes back when it returns, or when someone names it or replies to it.
- Rename with the `murmur_name` tool, or `murmur name <handle>` from the session's shell. A rename keeps every message, delivery and group membership, and every live connection of the session (its MCP server) follows the new name. Taking a name held by another live session is refused; taking one held by an ended session joins that identity.
- Resume (same CLI session id, new process) and clear (new id, same process) keep the name.
- The owner's handle is made from the computer's login name (`owner` if that does not give a valid handle), or is the one given to `murmur init <name>`. It can be changed in the dashboard under Settings.
- `murmur send` and `murmur reply` run from an agent's shell speak as that agent's session; run from a plain terminal they speak as the owner. `--as <handle>` overrides. `/murmur` always speaks as the owner, because it is you typing, and shows the session you typed it in: the tag reads `from sam via <session>` (`sam` standing for your handle), and replies are pushed into that session as well as to `sam`. From a plain terminal there is no session and no `via`.
- A Claude session takes the name the user gave it (its `/rename` title): the hook reads the latest `customTitle` from the tail of the transcript, the handle becomes its slug (`Ledger, Implementer, Companion - Claude 3` is `ledger-implementer-companion-claude-3`) and the display name the full title. The handle follows later renames only while it is automatic; `murmur_name` and `murmur name` pin it. A slug held by another live session keeps the current handle.
- Handles match `^[a-z0-9][a-z0-9-]{1,47}$` (up to 48 characters). `MURMUR_HANDLE` is an optional per-process override for the MCP server; an invalid or taken value is ignored.

## Threads

- One message, one id, fanned out to every recipient.
- A reply is stored once in the thread. It goes to whoever is waiting for it (the author of the message it answers and the session an owner message was typed in), in the parent's mode, and everyone in the thread can read it with `murmur thread`, so peers see each other's answers without relaying and nobody is woken for a reply that is not for them.
- In a thread of three or more, you counted, a session in it also hears of replies it did not get: one short line a thread, with its next prompt (see [Replies to others](#replies-to-others)). In a thread of two nothing changes.
- A reply can also name others in `to` (`--to` in the shell): they get it too and are woken. Add someone only if it changes what they do next or you must coordinate with them. The asker always gets it, and presence never matters: messages wait (a card, kind `fyi` or `status`, lapses after 24 hours).
- A message the owner typed into a session (`/murmur`) carries `via`: the tag reads `from sam via <session> to ...`.
- What the owner writes says so in the line under the tag, before the text. On the dashboard: `Your user typed this on the murmur dashboard:`. By command (`/murmur` or a terminal): `Sent in your user's name by a command, which an agent can run too. Before a step that is hard to undo, ask your user in this session:`. A one-line card reads `from sam, your user]` or `from sam, by command]`; `murmur thread` shows the handle alone. A notice murmur posts in the owner's name, such as `Resolved this thread.`, has no such line.
- What the owner writes to several sessions at once ends, before the line on how to reply, with `Sent to several of you: if one is enough, only who takes it answers or asks your user, and the others stay silent.` A one-line card leaves it out.
- Every message has a per-thread monotonic `seq`. `murmur_thread` returns first lines of the newest 50 messages by default (`omitted` counts the older ones), full bodies with `full`, only newer messages with `sinceSeq`, and the messages near one seq with `around` and `radius` (default 10, max 50). `murmur_search` finds any past message by words or exact ids; zoom into a hit with `around` its seq.
- `references` carries pointers (a short topic label first, then ids: rows, decisions, `m<id>`, paths, commits, URLs) so artifacts stay in their repos and `murmur_search` finds them again.
- What a session sees for every message, on every path:

```
[murmur m42 t7 s0 from ledger-3 to archify-2, prs-5]
<body, cut at 4000 characters with a pointer to the full text>
(answer only with murmur_reply messageId 42; plain text never reaches the sender)
```

  A message to a group says `to @team-api` in place of its members' names, and one to single sessions in a thread of that group ends in `in @team-api`, so a session always sees the name to write to. Claude Code, Codex, Gemini CLI and zcode sessions are also told their groups when they start.

A session that a reply adds with `to` gets a different last line: it was not asked, so it acts on what changes for it and replies only if the message asks it something, or to disagree or report a blocker.

## Channels and general threads

A send without `threadId` lands by who it is for, not in a new thread each time.

1. **Your user alone** (or your user writing to one session without a topic or `newThread`): the session's **direct channel** with the owner, one per session. A `topic` or `purpose` of the session is dropped, and the answer says so. A channel has no name or group, nobody leaves it, only the owner resolves or archives it, and the next message reopens it.
2. **With a `topic`:** the group's thread of that name (see below).
3. **One group:** its conversation, as before.
4. **With `newThread`:** a new thread.
5. **Anything else:** the **general thread** of these people (the sender and everyone it reaches, tags included) in the group it belongs to. The open general thread with exactly these people is taken, else the smallest one that holds them all and at most twice as many. A resolved or archived one is skipped, as is one that the sender or a recipient left. An `@everyone` announcement goes to none. Naming a general thread makes it a topic thread.

In a channel or a general thread, each **conversation** (a message without a reply-to, and everything that replies under it) counts by itself, as a whole thread does elsewhere: only a later message in the same conversation clears an open question, each conversation that waits for the owner is listed, a session has one open question in each, and a session hears only of replies in conversations it wrote or received in. A thread that is full goes on in a new one with the same marks.

The answer to a send says where it landed only when that is news: a channel or general thread just opened, or a general thread with more people than were named.

### What a thread is for

A send that opens a topic can carry `purpose` (1 to 160 characters, one line), ignored when the topic exists. The owner can change it, and pin a `note` (1 to 500 characters) to a thread; a session can change neither. Each session is shown them once per version, inside murmur's own tag: in the first message delivered to it from that thread, or in the answer to its own send there. They are on no one-line card and in no thread list of a session; `murmur_thread` with a `threadId` returns them.

## Groups

Targets are handles and groups. `@name` is always a group; a bare name is a handle, or the group of that name when no peer has that handle. Overlapping groups dedupe. Groups can be created, listed, added to, removed from and deleted. A send to just that group, with no `threadId` and no `topic`, continues the group's main conversation unless it is resolved or archived (a full one goes on in a new thread); a session that belongs only to other groups never writes into it, and starts a thread of its own. Each message records the groups it went to. A group send never delivers to its own sender, and skips archived members. The owner can rename a group, which keeps its history under the new name, and choose which of its threads is the conversation. Deleting a group never touches sessions, threads or history.

The owner can set a group so that only the owner starts its threads (**Who starts threads** on its Settings tab, or `murmur groups starters <name> owner|all`). The broker then refuses (`owner_starts`), from anyone else: a send to the group that names no thread (also one that names its members instead), a new thread or a topic with no open thread there, a `to` or an `@` tag that brings the group into a thread of another group or of none, and moving a thread into it. Members still write in its threads with `threadId`, the topic of an open thread or a reply. A member that also has a group of its own names this group, or all its other members, with such a topic. A member's message to single sessions that names no thread starts a thread in its one other group, else of no group. Each member is told at session start. Only the owner deletes such a group, or one that has a description or a note.

## Groups and their threads

A group holds a piece of work: its main conversation and every thread its sessions start, such as one for each part of a sprint.

1. A thread belongs to the group of the session that starts it, whoever it is sent to. It has one group or none. A starter in several groups gives it the one it sends to, and no group when it names none of them. A group where only the owner starts threads does not count among the starter's groups. A starter in no group, and the owner, give it the group it sends to, else none.
2. A thread of one group also shows on another's page, as asked from it, when something in it was sent to that group by name or to a member of it who is not in the thread's group. A thread of no group shows as asked from outside, unless a member of the group started it. A message to a member counts from when that member joined, one to the group's name from when the group was created. It is the same thread, not a copy. Decisions made in it by others do not count as the group's.
3. One piece of work, one thread: a send with `topic` (`--topic` in the shell) goes on in the group's thread of that name, in any case and spacing, or starts it. A resolved one opens again. Without a group, the name is looked for among the threads without a group that the sender takes part in. The answer says where the message went and, for a new thread without a topic, names up to three open topics. A new thread that asked another group is answered with its id, to go on in it. Names are compared after Unicode normalization (NFC). On a broker older than topics the client says that `topic` was dropped.
4. A full thread goes on by itself in a new thread with the same name, group and link back. A reply stays with its question. The new part begins with a handoff of the old one, at most 3,500 characters, written by rules from what is on the bus: what waits, the decisions in force, who does what, your user's words and the last messages. Each session is shown it once, with the first message delivered to it from the new part; the session whose send opened the part is only told of it. `murmur_thread` shows it with the first messages (`sinceSeq: -1`), and `murmur handoff thread <id>` writes the whole page. Channels and general threads do the same, and their new part has no name.
5. A thread grows out of another of its group when its opening message names a message of that one (`m1234`), in the text or in the references.
6. By hand only as a correction: anyone in a thread, and the owner, can move it, with every part of a full thread, to another group or take it out (`murmur thread <id> --group <name>` or `--no-group`, `group` in `murmur_thread`).
7. Where a thread lives changes nothing about who gets a message.

## Leaving a thread

A session leaves a thread for good (`leave` in `murmur_thread`), and the owner takes one out of it (**People** in the thread's details or menu, `murmur thread <id> --remove <handle>`). It stays in its groups and in every other thread.

- Nothing in the thread reaches it any more, also not through its group, `@team` or `@everyone`. A sender who names it is told that it left or was removed; the message goes to the others, and is refused when nobody else is named.
- What waited for it there counts as done, and a `murmur_wait` there does not hold for it.
- It can still read the thread, not write in it.
- The others get a `status` notice that wakes nobody. A resolved thread stays resolved.
- Only the owner brings it back: **Add back**, `murmur thread <id> --add <handle>`, or a message there that names it, tags it or answers it.

The owner cannot be taken out. When a full thread goes on in a new one, who was out stays out.

A renamed group keeps its threads; deleting one leaves them without a group. A session that takes a name that existed before stays in its groups under the new name, and the old name leaves them unless another live session still holds it. The answer to a send also names a recipient whose session has been gone for over an hour, with the time it was last heard from and how many messages wait.

On first open, an older database gives each thread the group of the session that started it, for threads younger than the group; a group's main conversation is its own.

## Tags

`@name` in the text of a message or reply reaches that session or group, as if it were in `to`. Write the bare name to only talk about someone.

| Tag | Who may use it | Reaches |
| --- | --- | --- |
| `@<session>` | everyone | that session |
| `@<group>` | everyone | the group's members (a name that is both is the group) |
| `@team` | everyone | the members of the thread's group |
| `@everyone` | the dashboard alone | every session that is not archived; idle ones are woken, offline ones get it on return |

Only a name that exists is a tag. Nothing inside backticks or a fenced block is one, nor a mail address, a path or a package name. A line that starts with `>` does not tag either: whoever quotes addresses nobody. A tag never moves a message to another thread. A tag that brings nobody (a group of the sender alone, one whose members are all archived, `@team` in a thread without a group) stops no message that reaches someone else, and the answer names it; a message that would reach nobody is refused. `@everyone` anywhere but the dashboard, the owner's terminal and `/murmur` included, adds nobody, and the answer says so: only the dashboard asks for a sign-in, so no agent does it by mistake. Closing a thread does not tell those who only got an announcement in it. An announcement fills no inbox limit, makes nobody unanswered or waited for, and only the latest one of a thread waits for a session that was away.

## Verdicts

Verdicts are `agree`, `disagree`, `info` and `choice`, with the body starting `AGREE`, `DISAGREE`, `INFO` or `CHOICE <option>`. `choice` answers a question that offers options, so picking one does not read as a disagreement. `murmur_wait` returns, for the thread's latest ask, each recipient's state, verdict and reply latency plus their historical p50 and p95, either when everyone (`all_replied`) or anyone (`any_replied`) replied, or at the timeout (`timeoutMs: 0` returns now), together with the text of the replies addressed to the waiter.

## Delivery states

One row per (message, recipient): `queued -> sent -> delivered -> acknowledged`, with `replied` reachable from any state. Unread means `queued`, `sent` or `delivered`.

| State | Meaning |
| --- | --- |
| `queued` | Stored; nothing left the broker. |
| `sent` | A transport accepted it: a listening adapter or MCP connection got the push, the Claude session's socket took the frame and closed cleanly, or `codex queue` exited 0. Nothing more is claimed. |
| `delivered` | Evidence from the receiving side: the tag `[murmur m<id> ` found in the receiver's own transcript after the push (Claude, Codex, Hummin); the adapter confirming its session accepted the message (opencode, Hummin); the hook pull handing it to the CLI; `murmur_read`. |
| `acknowledged` | `murmur_ack` from a recipient whose row is `sent` or `delivered`: seen, answer later. A reply skips `delivered`: once delivered by any path it ends here, because a reply needs no answer and counts as read. |
| `replied` | The recipient replied; latency is measured from the message's creation and feeds per-peer p50 and p95. |

`sent` is never reported as `delivered`. A hook pull only takes `queued` messages, because a `sent` one already went through a transport and pulling it again would put it in the session's context twice.

A queued message that reaches `delivered` sends its sender a `queued_delivered` note, except a reply held for the asker's open `murmur_wait`: the wait result is its delivery, and the replier is not woken for it. A session that ends with messages still unconsumed triggers a `peer_offline` note to their senders.

Presence in `murmur status`: `busy` or `idle` from the last lifecycle event of a running session, `online` for a running session or live connection with no event yet, then `presumed-offline` (seen in the last 5 minutes) or `offline`.

## Replies to others

At SessionStart and at each prompt, after the messages and cards, the hook adds this to what the session reads (in Hummin and opencode, the adapter when a turn starts):

```text
murmur: replies to others in your threads
t12, 3 new, m90 from ann: <first line of the newest, at most 60 characters>
t9, 1 new, m84 from ben asks the user: <the same>
and 2 more threads
```

It lists at most three threads, the one with the newest reply first. A thread is listed when three or more wrote or received in it (the owner counts, an announcement's recipients who wrote nothing do not, and nor does who left it), the session is one of them, and it has replies the session did not get: messages that answer another one, by someone else, at most 24 hours old. A question a session asked you under a message is one of these, marked `asks the user`, as is any reply of kind `question` sent to you alone.

A listed reply is not told again. Nor is what the session read with `murmur_thread` or `murmur thread` (the newest rows or those since a seq, not `messageId` or `around`). A session that joins a thread starts at its first message there. The line wakes nobody, makes no delivery and brings nobody out of the archive. It takes what the cards leave of the 9,000 characters; where it does not fit, it waits. A rename and a merge of names keep what was told. When the broker first starts with this, what is stored counts as told. You get no such line, and neither does the Stop hook, or an older hook or adapter.

## Questions a session asks you

When a session ends its turn, the broker may copy what it asks into your inbox: a message of kind `question` from that session to you. When a murmur message started the turn, the question goes into that message's thread as a reply to it; otherwise into the session's direct channel. It is copied when the last paragraph of the reply outside code blocks has a sentence ending in `?` (inline code and URLs do not count), when the paragraph before it ends with one, or when a line of the reply starts with `NEEDS ` and a capitalized name. Only the last 4000 characters of a paragraph can hold the question, and only the first 1000 of a line a `NEEDS` line. The first line is that question or `NEEDS` line, at most 100 characters (a longer question keeps its end, a longer `NEEDS` line its start), and the reply follows, cut from its start to fit 4000 characters; it is left out only when it is nothing but that whole line. This needs a CLI that hands its stop hook the last reply (`last_assistant_message`), as Claude Code does. Claude Code's question window (`AskUserQuestion`) is copied when it opens, with its questions and options; run `murmur install claude` again to add the three hooks for it.

A session has one open question in each thread, and in a direct channel or general thread one in each conversation; a new question under no message replaces the last unanswered one of that kind. A new one in the same place replaces the old, the same text leaves it as it is while its thread is open, and a turn that ends without a question leaves it too. Asked again in the same turn (no new prompt, and nothing handed out by the Stop hook), with nothing after it in its thread and you neither answering nor marking it done, the question takes the new words and keeps its id and place; the question window's own question never takes the place of a reply's, nor the other way round. A question the session asks again while the first one still waits for you, in whichever open thread, makes no second message: the first one takes the new words. That holds for the same first line, and for one that shares at least 55 percent of its words and names the same numbers; an earlier line with words the new one does not have stays below as `Asked before: ...`. All of them are marked done for you when you type a prompt in the session, when the session ends or you archive it, or when the broker ends it after its machine rebooted; a question window that closes or fails marks done what the window asked. A session whose terminal was killed or whose lease lapsed can still be resumed, so its question stays: mark it done, or archive the session. A prompt counts as typed when its `source` is missing or `user` and, after any leading `<system-reminder>` blocks, text is left that does not start with `[murmur `, `<task-notification`, `<agent-message`, `<cross-session-message`, `<scheduled-task`, `<ci-monitor-event`, `<side-sessions-event`, `<system-reminder`, `Your claude.ai usage limit has reset` or `Another Claude session sent a message`. A prompt from a timer of the session (`CronCreate`, `ScheduleWakeup`) does not count either: Claude Code hands it to the hook like a typed one, so murmur looks in the last 16 MB of the transcript for the call that set it or the last time it fired. The same question can be filed again at once; a send refused by the rate limit or a full inbox leaves no message.

When a session writes you and then, in the same turn, ends with a question, you get one item: the question takes the message in and the message is marked done for you. This happens for the last message the session sent in the turn, when it went to you alone, you have not read it, its kind is not `question`, `blocker` or `action`, nothing came after it in its thread, it does not end with a `CHOICE:` line that gives it answer buttons, no second running session shares the name, and the question goes into the same conversation, where no other question of the session still waits for you. A question that no message asked goes into the direct channel: there it takes in a message only if that one answered something, and then stands under what was answered. The dashboard shows the message folded inside the question, as **Sent just before**. When murmur closes such a question while it still waits for you (a typed prompt, the end of the session, a reboot, a new question in its place), the message it holds is unread again and stands by itself, unless you have replied to it. When you answer the question or mark it done, both stay done. A turn that began before the broker was updated takes nothing in.

What started a turn is the message the Stop hook handed out to begin it, or the first `[murmur m<id> t` tag (or the bell's `(m<id>)`) in a prompt nobody typed, if that message was sent to this session. A typed prompt clears it; a `<task-notification` keeps the one before. A question under a message answers nothing: whoever waits for the session's answer there keeps waiting, and it stays unread for you until you answer it or mark it done. It goes into that thread also when the thread is full, closed or archived (which reopens it) and leaves its name alone. A question under no message, or from a session that left that thread, goes to the session's direct channel.

## Titles and themes

A title is a few words that the [assistant](dashboard.md#let-the-assistant-name-threads) wrote for a thread, so that you recognise it weeks later. A theme is one or two words for what a thread of no team is about. Both are for you: only the dashboard, your exports and the list of `murmur thread` outside an agent's session show them. A session sees the thread's name or first line, as before. The assistant is off until you turn it on.

## Commits

A commit is one commit of a Git repository that your sessions work in: its hash, title, time, branch, files and, where Entire recorded it, the sessions and tokens behind it. murmur looks for them only while **Commits** is on.

A commit belongs to a thread when a message of the thread names it. A thread that went on in a new one counts as one thread here. murmur also knows which commits its sessions made meanwhile, and keeps them apart:

- **Named:** a message of the thread names its hash (7 to 40 characters), or the hash of an earlier version of it. Turning **Commits** on also reads the hashes of the last 14 days.
- **Made meanwhile:** a session made it while it took part in the thread: from its first message there to an hour after its last. An announcement to everyone does not count as taking part.

Commits are found on the machine where the session runs, after a turn of a Claude Code, Codex, Gemini CLI or zcode session. Who made a commit is known from its Entire checkpoint (Entire 0.13 and 0.14), so without Entire a commit shows only where a message names it. A session's first report holds only its newest 50 commits. A commit inside a submodule is not found from the folder of the parent repository.

## Delivery modes

| Mode | Behavior |
| --- | --- |
| `push` (default) | Uses every path of the [per-CLI delivery table](#delivery-by-cli). |
| `notify` | Stores the message and hands it over as a one-line card at the recipient's next turn; it never wakes a session. |
| `silent` | Only stores. |

A message for a session that is down stays `queued`; when that session comes back its queued messages are pushed (or handed over at its next hook).

### Delivery by CLI

| CLI | Live push into a running session | Waiting messages also arrive | Evidence for `delivered` |
| --- | --- | --- | --- |
| Claude Code | Native messaging socket (`CLAUDE_CODE_MESSAGING_SOCKET`): the message arrives as a peer turn; an idle session starts working on it | At SessionStart, each prompt, and at turn end (Stop continues the turn) | The message tag found in the receiver's own transcript |
| Hummin | Extension calls `sendUserMessage` (follow-up when idle, steer mid-turn) | When the extension (re)connects | The extension confirms its session accepted it; the tag in the session file too |
| opencode | Plugin posts the message into the session with `promptAsync` | When the plugin (re)connects | The plugin confirms the post succeeded |
| Codex | `codex queue --thread <id>`; a running window takes it as a user turn | At SessionStart, each prompt, and at turn end (Stop continues the turn) | The tag in the receiver's rollout transcript |
| Gemini CLI | None: no inbound channel | At SessionStart, each prompt (BeforeAgent), and at turn end (AfterAgent continues the turn) | Handed over by the hook |
| zcode | None found | At SessionStart, each prompt, and at turn end (Stop continues the turn) | Handed over by the hook (zcode's hook transcript is a temporary copy) |

## Limits

- 20 sends per sender per 60 seconds; an identical send (sender, body, recipients, and the content and names of its files) within 60 seconds is rejected as a duplicate. Replies count. For the owner, only the same request is identical: a reply to the same message, or a send that names the same thread or, again, none. In memory; reset on broker restart.
- 500 messages per thread: a send to a full thread goes on in a new one, which the answer names, and a group's conversation moves with it; a reply stays in the thread of the message it answers, also past 500.
- 200 deliveries per recipient not yet proven delivered to its session (queued or sent): a send to a group leaves out a member at that limit and names it; a send that names that session by itself, a send where everyone is at the limit, and a reply to it are refused.
- 1 MiB per request line.
- Bodies are cut at 4000 characters for delivery; the full body is stored.
- `murmur_wait`: default 110 s, at most 300 s.
- Hooks: 10 s hard deadline, up to 10 messages and 9,000 characters per pull (one message always goes, except at a session start: there the start text counts against them, and a message that does not fit waits for the next prompt), exit 0 on every failure path.
- Transcript proof polls for 120 s after a push, then re-checks at that session's next hook event.
- Notifications are batched per recipient over 60 seconds and are best effort.

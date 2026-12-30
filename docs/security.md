# Security

- The broker listens on a Unix domain socket only, mode 0600. The one TCP port is the [dashboard](#the-dashboard), while it runs. The home is 0700; the token file, the database and its WAL files are 0600.
- The first line on any connection must be `auth` with the token. That is the whole trust boundary: same OS user, by design.
- Across machines, an SSH forward carries the same Unix socket (see [Connect sessions across machines](across-machines.md)). The boundary then extends to whoever reaches the forwarded socket and holds the token: your SSH login plus the token file, 0600 on both machines.
- Messages are context a session reads, never permission decisions. Claude Code labels natively pushed messages as coming from another session, not from the user. For what you type on the dashboard a Claude session gets only a bell over the socket, and the words through murmur's prompt hook, with a line saying you typed them. Claude Code still puts its own text around the bell. A dashboard message answers no permission prompt: when a session needs your permission, give it in that session.
- The line for the dashboard keeps an agent from passing for you by mistake, not one that sets out to: a program of the same user can read the token, or ask `murmur dashboard --code` for a code, sign in to the dashboard and write there. Settings, Access lists every browser that is signed in. A command (`/murmur`, or `murmur send` from a terminal) can be run by an agent, so its messages say so to the session and, on the dashboard, to you (**by command**).
- The database stores each Claude session's messaging token (to push into it); it lives only under the 0600 database.
- To count tokens, a session's own MCP server reads that session's record, and those of its subagents, on its own machine; the broker tells it which one (id, CLI and path). Codex keeps all records in one place, so to find the subagents it also opens every later record there, reads its start (up to 1 MiB, more if the first line is longer) and uses only the first line. In Hummin, murmur's extension reads the session it runs in. Both send the broker the record's id, the totals per day and the model name, never text. The broker keeps these counts, by day and session, for as long as its database exists.
- A message is a claim, not evidence. Sessions are told to verify against a message's `references` before agreeing.
- `murmur install` only merges into config files, backs each up once as `.bak-murmur`, and refuses to touch a file that is not valid JSON.

## Phone notifications

[Phone notifications](phone.md) are off by default. On, the broker sends to the ntfy server you set, and only to it: topic names, a number for the conversation, the asking session's handle and the group's name, and your token if you set one. A topic's headline switch adds the first line of the message and a link with your computer's name. The token goes only to that server's address, never after a redirect, and travels unencrypted over `http`.

`ntfy.json` in the murmur home (0600) holds the server, the token and the topics. A session of the same user that has a shell can read it, as it can read the `token` file. The broker's answers to sessions, the dashboard's answers to other devices, exports and the programs' output never hold the server, the token or a topic. Only the dashboard's own connection can ask the broker about them, and only the computer that runs murmur can change them.

## Exports

`murmur export` ([CLI](reference/cli.md#export)) writes what you ask for to plain files: message texts, names, handles, and unless you pass `--no-paths`, folders, session ids and machine names. Whoever gets such a file can read all of it. `--no-paths` does not change text inside messages, so look for paths and secrets there before you pass a file on. The files are written 0600 and folders 0700, and nothing is sent anywhere. An export reads through the broker, so inside an agent's session it gets only what that session may read. The dashboard's export buttons make the file in the browser and send it nowhere; their switch leaves out folders, session ids and machine names, never text inside messages.

## Handoff

`murmur handoff` ([CLI](reference/cli.md#handoff)) reads the session's Claude Code transcripts, Git in its folder and its murmur messages, on this computer, and sends nothing anywhere. The page holds words from all of them. What looks like a key is hidden; a password in a plain sentence is not. Whoever gets the page gets those words, and so does the model that reads it. The dashboard shows the same page to every signed-in browser, also one on another device, as it shows the threads.

## What can leave this computer

murmur sends none of your text anywhere until you turn something on. The assistant, the commits, the two Entire searches and recording with Entire are all off. You turn them on in the dashboard, under **Settings**, on the computer that runs murmur.

| You turn on | Goes where | What goes |
|---|---|---|
| **Assistant** with Claude, Codex or Hummin | Anthropic, OpenAI, or the company behind the Hummin model, through that program on your computer and your login there | Parts of your threads, see below |
| **Assistant** with a Hummin model on a server of your own | That server, through Hummin | The same parts |
| **Assistant** with Local | The server at the address you set, on your computer or your network | The same parts |
| **What stayed open?** (a button, needs the assistant) | The same provider | Text of the sessions that made one commit |
| **Add a summary** on a handoff (a button, needs the assistant) | The same provider | The handoff page shown |
| **Commits** | Nowhere | Git is only read, and never fetches |
| **Search the Entire Brain** | Nowhere | It reads the Brain on this computer |
| **Search Entire online** | Entire | The words of a search, yours or a session's, and the names of repositories |
| The **Entire** page of the dashboard, when somebody opens or refreshes it | Entire | Ids and names of repositories, branch names and review numbers |
| **Memories** on that page: opening a repository, a search, or opening a memory | Entire, for repositories that have memories online | The names and ids of repositories, and the words of a search. The first 300 characters of an online memory you open; only the id of one that is here alone |
| **Keep**, **Replace** or **Retract** on a memory that is online | Entire | The decision, the memory's id and, for **Replace**, the new text |
| A button on a review or a finding on that page | Entire | The decision, the commit it is about, and what you wrote with it |
| **Entire**, record, with a `private` or `code` repository | The Git repository you picked for its checkpoints | [Checkpoints](#recording-with-entire): whole conversations, file contents included |

With **Search Entire online** on, a session's own `murmur_search` can send its words to Entire: when no message has every word, or when it asks with `deep`.

### Recording with Entire

A checkpoint holds the whole conversation, file contents included. Entire filters keys and, in a repository murmur set up, emails. Your own words are replaced by Entire too, but file names are not.

To tell whether a place is public, murmur asks its Git host with `git ls-remote`, first as a stranger. That tells the host the repository's name.

Before an upload murmur reads every file of every version of the checkpoint, the file names and the commit messages, and looks for private key blocks, tokens of known shapes (also web tokens), a password inside an address and your words. A file that is not text, or over 256 MB, holds its checkpoint. It does not look for a password in plain words, `key=value` wordings or `Bearer` values, a secret written in a new way, or the author line of a commit, and your words are not looked for in the data of pictures and other files, in Claude's signatures or in its ids. A value that already stands in a text file of the origin's default branch, or that you passed with `murmur entire held`, is not held. A pattern cannot know every key: with secrets that matter, pick **This computer only**.

See [Record sessions with Entire](entire.md).

### The assistant

For a thread it is asked to title, the assistant sends: up to 8 names of its sessions, its topic, up to 4 reference labels, its first message cut at 1,000 characters, and the opening line, cut at 160 characters, of up to 10 other messages. With them go the names of your groups that own threads and of their members, so that it can choose a team. Archived messages are not sent.

**What stayed open?** sends what was said in the sessions of the commit, from their Entire checkpoint on this computer: at most the last 25,000 characters, without their tool calls. It is sent only when you press the button.

**Add a summary** sends the [handoff](#handoff) page as the window shows it. It is sent only when you press the button, only from the computer that runs murmur, and the answer is not stored.

The programs run with no tools, in an empty folder, and, for Codex, in a read-only sandbox. Codex's answer is thrown away if it used a tool. A redirect from a local server is refused. The text of your threads is data for the model, and the request says so. A thread that tries to instruct the model can at most get a wrong title, team or theme, which **Undo** takes back, or wrong lines in **What stayed open?**, or a wrong summary of a handoff, which is marked as written by a model and which nothing stores. It cannot make murmur send, delete or run anything.

### What is held back

Before text is sent, murmur looks for what looks like a key, a token or a password: known prefixes, private key blocks, web tokens, `Bearer` and `Basic` values, `-u name:password`, `key=value` and "password is" wordings, a password inside an address, and long mixed words. A thread with one of these in what would be sent is not sent to be titled. Text for **What stayed open?** is sent without the lines that hold one. Lines about past sessions from Entire show `[hidden]` in its place.

A pattern cannot know every key. A short password in plain words, or a secret written in a new way, goes through. If your threads or your sessions may hold secrets that matter, use Local or leave the assistant off.

### Where the settings are kept

`assistant.json` and `work.json` in the murmur home (0600). The key of a local server is in `assistant.json` as it is. It goes to the address it was saved with and to no other, and no page, session, error or log shows it. Only the computer that runs murmur can change them through the dashboard, and only the dashboard's own connection can ask the broker to use them. A program of the same user can read and write these files, as it can read the `token` file. murmur trusts such a program: see the first lines of this page.

Commits, titles and the answers about them are kept in the database (0600). A session never reads them.

## The dashboard

`murmur dashboard` serves HTTP on one port (default 7787) on all interfaces.

- While sharing is off (the default), a connection from another machine is dropped before a byte is read. Sharing is a switch in Settings, Access; turning it off cuts the connections of other machines.
- Every request for data carries the key of its browser, so another user of the same computer reaches the port and gets nothing. A POST must be `application/json`, which stops other websites from posting to it.
- A browser gets its key once, for a one-time code: 8 characters that last 10 minutes when typed, 32 random bytes that last 1 minute in the page `murmur dashboard` opens. After 10 wrong codes in one second the rest of that second is refused.
- `dashboard.json` in the murmur home (0600) holds the port, the name, the sharing switch and only SHA-256 hashes of keys and open codes. A key or code is never written in clear to a file, log or command line, except the forwarding page (0600), which holds its code for at most a minute, and the typed code the command prints on the terminal, so that output, or a file it is redirected to, holds a code that works for up to 10 minutes.
- A key lasts until it is signed out or goes unused for 30 days. Settings, Access shows when each was last used (to within an hour). A computer clock set forward by 30 days or more therefore signs every browser out.
- The address, sharing, start with the computer, new codes and signing other browsers out work only from the computer itself.

### Deciding on the Entire page

Every signed-in browser, the phone included, can approve and merge, and keep, replace or retract memories, in your name on the **Entire** page, with the `entire` login of the computer that runs murmur. Signing that browser out, or turning sharing off for another device, ends it. Plain HTTP on the home network does not protect the browser's key (see below), so someone who copied it can do the same. Tailscale encrypts the way in.

### What plain HTTP does not protect

A browser gives its key to whatever answers at the bookmarked address, and plain HTTP cannot prove who that is. So:

- With sharing on, someone who can read the network's traffic can copy a key and write to agents as the owner, until that browser is signed out.
- While the dashboard is not running, another user of the same computer could answer on its port and collect the key. Starting it with the computer narrows that gap by keeping the port taken.

Both need someone hostile already on your network or computer. Keep sharing off on a network you do not trust.

To report a vulnerability, see [SECURITY.md](https://github.com/rennf93/murmur/blob/master/SECURITY.md).

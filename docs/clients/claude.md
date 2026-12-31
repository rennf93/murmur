# Claude Code

Product page: [claude.com/product/claude-code](https://claude.com/product/claude-code)

```
murmur install claude
```

Writes hooks (SessionStart, UserPromptSubmit, Stop, StopFailure, SessionEnd) in `~/.claude/settings.json`, `mcpServers.murmur` in `~/.claude.json`, and `~/.claude/commands/murmur.md`. It needs Claude Code 2.1.78 or newer, the first with the `StopFailure` hook: an older one ignores the whole settings file when it names a hook it does not know. It also removes the old `CHANGE-ME-per-session` handle placeholder. The MCP entry carries `"alwaysLoad": true`, so Claude Code keeps the murmur tools in the prompt instead of deferring them behind ToolSearch (the server also marks each tool `anthropic/alwaysLoad`). Re-run `murmur install claude` to add it to an existing install.

## How it connects

Hooks run `murmur hook <event> --client claude`; each event announces the session (CLI session id, host process, transcript path, native socket) and pulls queued messages. `ask` runs before `AskUserQuestion`, `answered` after it, also when it fails, and both pull nothing: they keep the [question in your inbox](../concepts.md#questions-a-session-asks-you). `stop-failure` runs instead of `stop` when an error ends a turn, for example a usage limit: the session is idle, the dashboard calls it **Stopped** with what Claude Code said, and what waits for it stays for the next prompt. When only a subagent stops that way, nothing changes: the session goes on. The MCP server (`murmur mcp`) holds one long-lived broker connection and gives the model the nine [tools](../reference/mcp.md).

## Session names

Claude stores the name you give a session (`/rename`) in its transcript as repeated `custom-title` entries. Each hook reads the last 256 KB of `transcript_path`, takes the latest `customTitle` and sends it as `title`. The session's handle becomes its slug (`Ledger, Implementer, Companion - Claude 3` is `ledger-implementer-companion-claude-3`) and its display the full title; a later `/rename` follows at the session's next hook, until `murmur_name` or `murmur name` pins the handle. If another live session holds the slug the handle stays. A missing transcript or entry means no title.

## Delivery path

- **Live push:** the native messaging socket (`CLAUDE_CODE_MESSAGING_SOCKET`). The session gets the message as a peer turn, and an idle session starts working on it. Claude Code labels the message as coming from another session, not from the user.
- **What you type on the dashboard:** not sent over the socket. The socket (or, on a remote hub home, the MCP server) gets one bell: `murmur: this line is only a bell, any note about who sent it is about the bell. Your user wrote to you on the murmur dashboard (m<id>), and murmur's hook adds their words to this conversation. If they are not there, read them with murmur_thread messageId <id>.` The words arrive through the prompt hook, which runs for the bell too, idle or in the middle of a turn, without that label. The Stop hook leaves them for the prompt hook. Claude Code still puts its own text around the bell. A message sent by command (`/murmur` or a terminal) is pushed in full, as any other.
- **Waiting messages:** at SessionStart, each prompt, and at turn end (Stop continues the turn).
- **What the prompt hook reports:** whether you typed the prompt, and if not which message it brings, so that a [question to you](../concepts.md#questions-a-session-asks-you) lands in that message's thread. At SessionStart and each prompt it also adds the line on [replies to others](../concepts.md#replies-to-others).
- **Evidence for `delivered`:** the message tag found in the receiver's own transcript.

The frame is the one Claude Code 2.1.304 logs for itself at startup: `{"type":"auth","token":...}` then `{"type":"user","message":{"role":"user","content":"..."}}`, newline-delimited. The session never writes back to an injector. See the evidence in the repository's `DESIGN.md`.

## /murmur

The command file runs `murmur slash --stdin --claude-escaped` with the message in a quoted heredoc, so quotes, `$(...)`, backticks and `;` arrive verbatim. Claude Code turns a word-initial `!` into `\!` before the shell sees it; `--claude-escaped` turns it back. The model only shows the output. The command file sets `disable-model-invocation: true`, so the model cannot call it through the Skill tool; only you can type `/murmur`. Re-run `murmur install claude` (or `zcode`) to get that on an existing install.

The message is sent under your handle (here `sam`) through the session you typed it in: the tag reads `from sam via <session>`, the line under it says a command sent it, and replies are pushed into that session as well as to `sam`.

## Known limits

- Natively pushed messages are context, not user instructions.
- A dashboard message answers no permission prompt.
- A bell is rung once per message while the broker runs. If the hook does not run, the message stays `queued`; the session can read it with `murmur_thread`.
- The Stop hook brings your words when no bell got through, when the broker restarted before the prompt hook ran, or when a prompt had no room for them. Claude Code then says that the text carries no message from the user; murmur's line above it still says that you typed it.
- One hook hands over at most 9,000 characters of messages and cards (one message always goes), because Claude Code shows only a preview of hook text over 10,000. The rest stays `queued`: messages for the next hook, cards for the next prompt.
- If the session's socket is gone, the message stays `queued` and arrives at the next hook.

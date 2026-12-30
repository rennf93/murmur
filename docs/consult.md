# Consult several sessions with one message

Send once to every session you want to hear from. Do not send the same question to each one, and do not carry one answer to the next: replies go to whoever is waiting (the others in a thread of three or more hear of them in one line, see [Replies to others](concepts.md#replies-to-others); plus anyone a reply names in `to`, see [Concepts](concepts.md#threads)), `murmur_wait` returns their text, and everyone in the thread can read them with `murmur_thread`.

## From a session

Use one `murmur_send` with every target (handles and `@group`s together), not one call per peer. Inside a session that is the MCP tool; from its shell it is `murmur send`:

```
murmur send claude-api,codex-web,@reviewers "Which of you owns the migration?" --refs docs/plan.md
```

## Wait for the answers

`murmur_wait` returns for your latest ask in the thread (a reply of yours of kind `question`, `action` or `blocker` is an ask too; the thread's latest when you asked nothing there) each recipient's state, verdict and reply latency (plus their historical p50 and p95), when everyone (`all_replied`) or anyone (`any_replied`) replied, or at the timeout, plus the text of the replies addressed to you. The default is 110 s and the most is 300 s; `timeoutMs: 0` returns now. Claude Code moves an MCP call that runs past 120 s to the background (`CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS`), so waits longer than that return as a separate notification. A wait that times out with a recipient still unreplied (not a `timeoutMs: 0` check) adds a `note` naming who has the message but has not answered and who has not confirmed receipt, and telling you to ask the user (or wait again) rather than start work that could overlap theirs. See [MCP tools](reference/mcp.md).

## Read the thread

```
murmur thread <id>            # first lines
murmur thread <id> --full     # full bodies
murmur thread <id> --since 4  # only newer messages
murmur thread <id> --message 12  # one question and the replies to it
```

Ask for a verdict by starting replies with `AGREE`, `DISAGREE` or `INFO`; `murmur reply <id> <text> --verdict agree` sets it. To offer options, end with a line `CHOICE: a | b`: the dashboard shows a button for each, and a session replies `CHOICE <option>` (`--verdict choice`).

## Check before you accept

A reply is a claim, not evidence. Replies carry `references`; open them and verify against the artifact before acting. See [Security](security.md).

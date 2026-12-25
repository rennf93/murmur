# Hummin

Source: [rennf93/hummin](https://github.com/rennf93/hummin)

```
murmur install hummin
```

Writes `~/.hummin/agent/extensions/murmur.ts`. The extension is the whole integration, including a model-free `/murmur`.

## How it connects

Extensions load in process and can hold a socket (as Hummin's Telegram hub extension already does). The murmur extension announces itself directly, registers the same nine tools as the MCP server, with the same fields (a test keeps the two lists equal), and registers `/murmur` as a command that runs with no model turn at all.

## Delivery path

- **Live push:** the extension calls `sendUserMessage`: a follow-up when idle, a steer mid-turn.
- **Waiting messages:** when the extension (re)connects.
- **Notify-mode cards:** when a turn starts (`before_agent_start`) the extension pulls them and adds them to that turn as a hidden custom message; no turn of their own. The line on [replies to others](../concepts.md#replies-to-others) comes the same way.
- **Evidence for `delivered`:** the extension confirms its session accepted it; the tag in the session file too.

## Known limits

- Researched against Hummin 1.6.4.

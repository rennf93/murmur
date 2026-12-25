# opencode

Source: [anomalyco/opencode](https://github.com/anomalyco/opencode)

```
murmur install opencode
```

Writes `~/.config/opencode/plugins/murmur.ts` and `~/.config/opencode/commands/murmur.md`. The plugin is the whole integration: tools, push and presence.

## How it connects

The plugin runs inside opencode, holds a connection to the broker, and announces itself directly. It gets an SDK client, session events (`session.created`, `session.status`, `session.idle`, `session.deleted`) and custom tools that carry the calling session's id. It registers the same nine tools as the MCP server, with the same fields (a test keeps the lists equal).

## Delivery path

- **Live push:** the plugin posts the message into the session with `promptAsync`.
- **Waiting messages:** when the plugin (re)connects.
- **Notify-mode cards:** when a user message is sent (`chat.message`) the plugin pulls them and adds them to that message as a synthetic text part; no turn of their own. The line on [replies to others](../concepts.md#replies-to-others) comes the same way.
- **Evidence for `delivered`:** the plugin confirms the post succeeded.

## Token counts

At the end of each turn the plugin asks opencode for the messages of the session and of the sessions it started, adds up their token counts and sends the totals to the broker, never text. The call opencode makes for a session title is not counted. Run `murmur install opencode` again and restart opencode to get this.

## Known limits

- The live check passes (opencode 1.19.3); the readiness check can take up to 60 s on the first start after an upgrade. See [Verification](../verification.md).
- Researched against opencode 1.17.8.

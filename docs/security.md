# Security

- Unix domain socket only, mode 0600; no TCP. The home is 0700; the token file, the database and its WAL files are 0600.
- The first line on any connection must be `auth` with the token. That is the whole trust boundary: same OS user, by design.
- Across machines, an SSH forward carries the same Unix socket (see [Connect sessions across machines](across-machines.md)). The boundary then extends to whoever reaches the forwarded socket and holds the token: your SSH login plus the token file, 0600 on both machines.
- Messages are context a session reads, never permission decisions. Claude Code labels natively pushed messages as coming from another session, not from the user.
- The database stores each Claude session's messaging token (to push into it); it lives only under the 0600 database.
- To count tokens, a session's own MCP server reads that session's record, and those of its subagents, on its own machine; the broker tells it which one (id, CLI and path). Codex keeps all records in one place, so to find the subagents it also opens every later record there, reads its start (up to 1 MiB, more if the first line is longer) and uses only the first line. In Hummin, murmur's extension reads the session it runs in. Both send the broker the record's id, the totals per day and the model name, never text. The broker keeps these counts, by day and session, for as long as its database exists.
- A message is a claim, not evidence. Sessions are told to verify against a message's `references` before agreeing.
- `murmur install` only merges into config files, backs each up once as `.bak-murmur`, and refuses to touch a file that is not valid JSON.

To report a vulnerability, see [SECURITY.md](https://github.com/rennf93/murmur/blob/master/SECURITY.md).

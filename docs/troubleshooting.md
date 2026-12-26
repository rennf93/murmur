# Troubleshooting

**`murmur broker is down; start it with: murmur serve`**
:   Autostart failed (for example `murmur` is not on PATH for that process). Run `murmur serve --daemon`. The CLI exits with code 2 for this case.

**Stale `bus.sock`**
:   A leftover `bus.sock` from a killed broker is removed on the next start; a second broker refuses to start while one is answering.

**Who is on the bus?**
:   `murmur status` shows each peer, its CLI, and presence: `busy`/`idle` from the last lifecycle event of a running session, `online` for a running session or live connection with no event yet, then `presumed-offline` (seen in the last 5 minutes) or `offline`.

**Install refuses a config file**
:   Install refuses to touch a config file that is not valid JSON; fix or remove it first. Every file murmur touched has a one-time `.bak-murmur` copy next to it.

**A hook or command cannot find `murmur`**
:   Every entry runs plain `murmur`, so it must be on PATH: `npm link` from a source checkout, or a global install.

**Codex hooks do nothing**
:   Codex asks you to trust new hooks once. Open `/hooks`.

**A message stays `queued`**
:   The recipient is down, or its CLI has no live push (Gemini CLI, zcode). It is handed over at the session's next hook event, or pushed when the session reconnects.

**Rate or duplicate errors**
:   See [limits](concepts.md#limits): 20 sends per 60 seconds per sender, and identical sends within 60 seconds are rejected (the limits say what counts as identical). The counters reset on broker restart.

**`murmur dashboard: port 7787 is taken by another program`**
:   If it is an older `murmur dashboard`, stop it. Otherwise pick another port with `--port`; it is remembered.

**Another device cannot open the dashboard**
:   Turn on Settings, Access, Share on the local network. If the name leads nowhere on that device, use the computer's IP address instead, or set the name under Settings, Access, Address, Change. Each name or address needs its own sign-in.

**macOS asks whether `node` may accept incoming connections**
:   The dashboard listens on all interfaces, so the macOS firewall asks once, also with sharing off. Deny it if no other device should reach the dashboard.

**The dashboard asks for a code again**
:   A browser is signed out after 30 days without use, or when someone signs it out under Settings, Access. A private window forgets its key when it closes. Get a code with `murmur dashboard --code`.

**The assistant is off, or it names nothing**
:   It is off until you turn it on under **Settings**, **Assistant**. It names a thread 10 minutes after its last message, among threads active in the last 7 days, and never one you named or undid. A thread with something that looks like a key is not sent.

**`Off: the setup file is damaged.` or `Last problem: the setup file is damaged.`**
:   `assistant.json` (assistant) or `work.json` (**Commits and search**) in the murmur home cannot be used. Fix it, or delete it and set the switches again.

**`give the address of the server first`**
:   The Local provider needs the address of your server: `http` or `https`, a host and a port, nothing after. Save it under **Settings**, **Assistant**.

**`claude`, `codex`, `hummin` or `entire` `was not found on this computer`**
:   Install the program, or put it on the PATH of the process that runs murmur. Restart the broker after that.

**`could not reach the server`, `the server did not answer in 90 s`, `the server answered ...`, `the server redirected`, `the server gave no list of models`**
:   Check that the Local server runs, that the address is right, and that it speaks the OpenAI-style `/v1/models` and `/v1/chat/completions`. A redirect is never followed, so give the final address.

**An error in the words of Claude, Codex or Hummin, or `did not answer in 90 s`, `ended with code ...`, `hummin stopped: ...`**
:   The provider refused or failed. Run the program by hand to see why (login, quota, model name), then choose the model again. The assistant pauses after a failure; saving a setting ends the pause.

**`codex does not list its shell features ...` or `codex used a tool ...`**
:   murmur runs Codex only with its tools off, and throws away an answer that used one. Update Codex, or choose another provider.

**`the answer is not JSON`, `the answer cannot be read`**
:   The model did not answer in the asked form, also on a second try. Choose another model.

**`the assistant pauses after a failed call`**
:   Wait until the time shown under **Settings**, **Assistant**, or save a setting there.

**`the daily limit is used up`**
:   Raise **Daily limit**, or wait for the next day. A local model has no limit.

**`the server asks for a key`**, **`the server refused the key`**
:   Your local server wants a key, or another one. Type it under **Settings**, **Assistant**, **Key**. A new address drops the key of the old one.

**`there is no thread to try it with`**
:   **Try it** needs a recent thread without anything that looks like a key.

**`commits are off`, or the page says **Commits are off.****
:   Turn on **Commits** under **Settings**, **Commits and search**.

**No commit found, or a commit is missing**
:   Commits are found after a turn of a Claude Code, Codex, Gemini CLI or zcode session that works in that repository. Without Entire a commit shows only where a message names its hash. A commit inside a submodule is not found from the parent folder.

**`a checkpoint on this computer cannot be read`, `checkpoints of Entire ... are not read, only 0.13 and 0.14`, `a repository on this computer cannot be read`**
:   The commits still show, without their sessions or tokens. Check the repository with `git` and use Entire 0.13 or 0.14.

**`no checkpoint of this commit can be read on this computer`**
:   **What stayed open?** needs the Entire checkpoint of the commit in a repository on the computer that runs murmur. Fetch it there.

**`nothing is left of the sessions without the lines that look like a key`**
:   Everything the sessions said was held back, so nothing is sent.

**`unknown commit`**
:   murmur no longer has this commit under that name. Open it again from the thread.

**`Restart the broker: it is older than this dashboard.`**
:   Stop the broker and start it again (`murmur serve --daemon`).

**`Set it on the computer that runs murmur.`**
:   This home belongs to a broker on another computer. Open the dashboard there.

**`Entire: ...` or `Brain: ...` under a search**
:   That place gave nothing: it was slow (the Brain has 2 s, Entire online 6 s), gave an answer that cannot be read, or said why itself. `Brain: no repository of these commits is on this computer` means there is no local repository to ask in.

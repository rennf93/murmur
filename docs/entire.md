# Record sessions with Entire

murmur can show how a computer records its Claude Code sessions with [Entire](https://entire.io), and it can do the recording itself. It is off until you turn it on. It works with Claude Code sessions only: Codex, Gemini CLI, zcode, opencode and Hummin sessions are not covered.

Set it up in the dashboard under **Settings**, **Entire**, or in a terminal with `murmur entire setup` ([CLI](reference/cli.md#entire)). Both ask the same questions in the same order. In the dashboard only the computer that runs murmur can change anything, and it changes the files of that computer. Recording needs Entire 0.14.1 or newer.

## The three modes

| Mode | What murmur does |
|---|---|
| `off` | Nothing is recorded or uploaded by murmur. |
| `compare` | It notes what it would pass on to Entire. It records and uploads nothing. |
| `record` | It sets the picked repositories up for Entire, passes the session events on and uploads what is clean. |

A computer has one mode, and it changes only when you change it. Where something records already, for example Entire's own hooks, compare comes first, and murmur passes nothing on for a project that those hooks record. `murmur entire compare` lists the commits murmur would have missed.

Entire's own hooks go on recording and uploading in every mode, as Entire is set up there. The **Entire** section says so for each picked repository that murmur does not record itself, and for the other repositories in which sessions of this computer were started in the last 7 days.

## The four questions

1. **Compare or record?**
2. **Which ones?** First the folders above repositories in which sessions of this computer run, then the repositories, those with the most sessions first. The answer is the whole list, also of those picked before. A repository that only lies in such a folder is left out when it has no commit on this computer (a clone that only holds checkpoints, for example) or its name starts with a dot. The window folds away the repositories whose own project hooks record them already: murmur does nothing there in either mode. A folder stands for every repository directly in it, and the whole conversation goes into each of them. A session started above a repository is only covered through its folder, so **All repositories** (in a terminal `all`), which takes no folder, names the folders it leaves out.
3. **Where do the checkpoints go?** Only with record, for each repository, and whether the setup is only for you or for the whole project.
4. **What must never be in them?** Only with record. Keys and emails are always filtered. Add your own words, one on a line, at least 3 characters each. In the dashboard, an empty field you did not touch keeps the words you have; a field you emptied takes all of them out.

Before anything is written, you see the list of what will be written and press **Go on**.

## Where the checkpoints go

| Place | Where they go |
|---|---|
| `here`, **This computer only** | They stay on this computer. |
| `private`, **A repository that is not public** | To the repository you name, as `github:owner/name` or `gitlab:owner/name`. |
| `code`, **With the code, to origin** | To `origin`, when no push address of it is public. |
| `as-is` | Entire is set up there by somebody else: murmur changes and uploads nothing. No other place is offered. |

Whether a place is public is asked of the Git host, first as a stranger and then with your own Git login. A place that cannot be told is refused.

**Only for me** writes files that are not committed. **For the whole project** also writes files that are committed, and Entire's own hooks record the project from then on. The exact files are in the list before **Go on** and in the [CLI reference](reference/cli.md#setup).

## A turn waits for Entire

In `record` mode, the hook of a Claude Code session passes session start, prompt, stop and session end on to Entire, and the turn waits for it: up to 10 s at a session start and at a prompt, 30 s at a stop. A session end is passed on in a process of its own. Entire's output is thrown away, so recording adds nothing to the session's context.

A session whose transcript is over the size limit (100 MB unless `limitMb` in `entire.json` says otherwise) gets one last session end, and nothing more of it is passed on.

## What is held, and how to pass it

Only `private` and `code` repositories upload, after a stop and after a session end. Before a checkpoint goes, murmur looks through it. One that holds a private key, a token of a known shape, a password in an address or one of your words stays on this computer, and so does one that holds something that is not text, or a file over 256 MB. [Security](security.md#recording-with-entire) says what is looked for and what is not.

The **Entire** section and `murmur entire` show how many are held and why. To see each value and pass it, run this in a terminal (never in an agent's session):

```
murmur entire held
```

It shows the repository, the kind, the first four characters and the length, and asks one by one. A word of your own list can never be passed.

## Turn it off

Press **Turn off** under **Settings**, **Entire**, or run `murmur entire off`. murmur takes back what it wrote. A file that is as murmur left it gets its old content back; in a JSON file that changed since, only murmur's keys go back; a Git hook that changed since is named with the lines to remove. What cannot be put back is listed. Checkpoints already made stay.

## The Entire page

The dashboard's **Entire** page ([Dashboard](dashboard.md#see-the-reviews-on-entire)) shows the open reviews, lists and searches Entire Brain's memories and says whether your agents record and remember. It needs no mode to be turned on, only the `entire` command and `entire login`. It runs `entire` on the computer that runs murmur, with the login that is there.

It asks only while somebody opens a tab of the page, a group, a repository or a review, or presses **Refresh** or a button, never by a timer, and only for what is open. **Refresh** asks again for what is open, and on **Reviews** also about each review that waited for your approval at the last look, in a shut group too, so that one you approved on Entire itself goes from the page. A decision made here asks again about that review alone. It writes to Entire only when a button is pressed: one press, one request, never a second try. Before it sends a decision it asks once more, and sends nothing when the commit or anything else you saw has changed. Each decision is a line in the dashboard's output: when, who, what, on which review or memory and how it ended, never your words. An answer is used again for a minute, the newest memories for ten, and the list of projects and what a quiet review or a dependency update waits for, for an hour. **Reviews** asks for:

- your projects, and which account is signed in;
- the open reviews of each project, and those in progress one by one;
- the quiet ones, or the dependency updates, one by one when you open that group, at most 100 of each;
- for a review you open: where its repository is, the changes beneath it, its findings, its memories and the sessions of its branch.

**Memories** opens with a list that asks for no memory: it takes the checkouts sessions worked in, the date of their newest commit from `git`, and the repositories Brain has connected from the files of Brain on this computer, whose folder it learns from `entire brain path`. Which repositories have no memories on this computer it tells from the sizes of Brain's files, and never reads what is in them; where it cannot tell, the repository stays in the list above. Opening a repository runs `entire brain memories tree` in its checkout, which Brain does not count as a use of its memories. A search runs `entire brain recall` in each checkout. Both ask Entire online for the repositories that Brain has connected there (their `hosted.json`) and that have memories there, which it asks each once; with `ENTIRE_BRAIN_NO_EGRESS` set nothing is asked online. Opening a memory searches again with its first 300 characters, in the checkout and, when the memory is online, at Entire. For one that is only here, only its id goes to Entire. With `ENTIRE_BRAIN_NO_EGRESS` set, opening asks Entire nothing: an online memory then shows a link to Entire and no buttons. **Keep**, **Replace** and **Retract** call Entire for the online one and `entire brain remember` and `entire brain memories retract` for the one here. What became of a memory is kept for each place. If a Retract or Replace is done in one place and not in the other, the memory says so and offers the other half.

**Agents** runs `git log` in each checkout, then `entire brain memories status` and `entire checkpoint list --outgoing` only where you made commits in the last 7 days, and asks Entire for your last 200 sessions. Brain's status counts the memories without dates and its full list can be large, so murmur keeps one count per repository and day, those of the last 7 days and the newest one from before them, in `entire-memories.json` in the murmur home.

For **Waiting checkpoints** it runs `entire checkpoint list --outgoing` in the checkout on this computer. The answers are kept in memory only, until the dashboard stops.

## Limits

- Claude Code sessions only.
- File names are not filtered by Entire. Only murmur's look before an upload reads them.
- Entire's own filter looks for one of your words only as you typed it. A text that stores an accent as a sign of its own keeps the word in the checkpoint on this computer; murmur finds it before an upload and does not upload that checkpoint. It can never be passed, as any of your words.
- After a setup that was killed half way, an edit made before taking back is overwritten in a file that carries Entire's marker.
- Where `.entire/` was there before, Entire's own `.gitignore` can show up in it after `off`.

If something does not work, see [Troubleshooting](troubleshooting.md#entire).

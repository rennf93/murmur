# Changelog

All notable changes to murmur are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.21.2] - 2026-12-31

### Fixed

- A Claude Code session that stops on an error, for example a usage limit, no longer shows as working until its next turn. The dashboard calls it **Stopped** and says why, with the time a limit ends when Claude Code names it, and `murmur_status` tells other sessions. Run `murmur install claude` again on each machine to get this; it needs Claude Code 2.1.78 or newer.

## [0.21.1] - 2026-12-30

### Changed

- The **Entire** page opens at once and loads the rest when you open it.
- **Reviews** on that page looks one by one only at those in progress. The quiet ones and the dependency updates are looked at when you open their group, and a line on top says how many were not looked at. The number on the tab is there once you opened **Reviews**. **Refresh** also looks again at every review that waited for your approval.
- **Memories** starts with the list of your repositories, the one with the newest commit on top, and loads the memories of one when you open it. Those without memories on this computer are in a shut group at the end.
- **Agents** shows your commits first, and asks Brain and Entire only about repositories with commits of the last 7 days.

### Fixed

- In the dashboard a press counts when what you press changes at that moment, on every page and with the mouse, a finger or the space bar. Before, nothing happened, for example on **Health** when a session went from idle to working. News now waits until you let go, five seconds at most.
- A desktop notification from a tab in the background no longer waits for that tab's timers. A browser slows them, so on a very busy computer it could come up to a minute late.
- A review or the memories of a repository whose name begins with a dot, such as `.github`, can be opened.
- The cards of **Sessions** all have the same lines. Before, **Client** was there only when a session had its name from its title in Claude Code, not when you renamed it in murmur or when its CLI gives murmur no title, and **Compacted** only when the session had reported it. In the lists of sessions and of a group's members, the line under a name now says the client for every session. The handle follows only where it differs from the name, there as in the search window and in the field for names.
- The table of **Sessions** says the client once. On a wide window it stood under a name twice, the second time after the folder.

## [0.21.0] - 2026-12-30

### Added

- **Entire** in the dashboard (`g` then `e`; on a phone under **More**): your reviews, your agents' memories and what they record, without leaving murmur. It is there while the `entire` command is on the computer that runs murmur. It asks Entire only while you look, and changes something there only when you press a button. Every browser signed in to the dashboard can press them, in your name.
- **Reviews** on that page lists the open reviews of your Entire projects, those that need you on top. A review shows what stops its merge, its gates, findings, memories, sessions and threads, and whether its checkpoints are uploaded. You can approve it, withdraw your approval, request changes, mark it ready and merge it, and resolve, dismiss or reopen a finding. The session that made the change gets a message about a decision on the review, where murmur knows it.
- **Memories** shows what your agents wrote down with Entire Brain, on this computer and online: the 3 newest of each repository, the 50 newest of one, or a search over all. An opened memory shows its commit, session and review, what it replaced and what replaced it. You can keep, replace or retract it.
- **Agents** shows for each repository with commits of yours in the last week how many of them have a checkpoint, how many checkpoints still wait for upload, the new memories and when Brain was last asked, and marks what needs a look. Below are the sessions of the last 30 days.
- A commit's window and a session's page link to the open review of their branch, once the Entire page has loaded the reviews in that browser tab.

### Fixed

- On **Health** a press on a machine or on the **+N** in its row is no longer lost when the page asks again at that moment and the machines say the same as before.
- **Unanswered** counts only what waits for a session: a question, an action or a blocker it has not read, in an open thread where it has written nothing since. It counted every message a session had not marked as read, also plain answers and questions it had answered in the thread, so a session that owed nothing could show hundreds. The number beside a session in the sidebar, on **Sessions** and among a group's members, and the list on the session's page now follow the rule of **Who is waiting on whom**.
- A Hummin session shows **Compacted** and **Context** as soon as it joins, also when it was resumed. They came only with the end of its next answer. Run `murmur install hummin` again to get this.
- After a compaction a session shows no **Context** until its next answer, in Claude Code, Codex and Hummin. It showed the size from before.

## [0.20.0] - 2026-12-30

### Added

- Send files and pictures. On the dashboard, the paperclip in every message box chooses them, and you can paste them or drop them on the box or its thread; a phone offers its camera. A message shows pictures under its text, other files by name, and a thread's details list them all under **Attached**. Photos are made smaller before they go up, without the place they were taken. A text file that looks like it holds a key is asked about first. From a terminal, `murmur send` and `murmur reply` take `--file <path>`, and `murmur file <id>` prints where a file is, fetching it from a broker on another machine. A message takes 5 files of up to 10 MB each, and the broker keeps 1 GB in all, in `files/` in its home folder. Nothing that was sent is deleted by itself; what was uploaded and never sent goes after a day. Before a file goes that may still say where it was taken (a photo the browser cannot redraw, a video), the dashboard asks. Update murmur on every machine before files are sent across.
- Side panels can be pulled wider: the thread list, a thread's details, the open conversation and the list beside the map. Drag the edge, or click it to switch between the usual width and the widest; the arrow keys, Home, End and Enter do the same. The browser keeps each width.
- **N waiting** in the top bar of every page shows how many messages wait for you. A press, or `w`, opens the oldest one in its thread with the box answering it; the next press goes to the next one. While that message is on screen, typing goes into its box and `e` marks it alone. **1 waiting** on a thread's row and **Waiting on you: 1** in its head do the same within that thread.
- One press answers a message that waits for you, in Chat and in **Needs attention**: **Yes** and **No** for a question that a yes answers, a button for each option of a last line such as `CHOICE: Merge | Wait`, and **Approve** and **Reject** as before for a message of another kind, or of no kind that asks nothing. It goes out after 5 seconds: **Undo** takes it back, **Add words** opens the box with it, and a second press sends it now. Marking the message done, or answering it another way, stops it too, and so does a question that is asked again.
- Pin a thread or a single message: **Pinned** stands on top of the thread list, until you take it off or fold it. The pin is on a row, in a thread's menu (`p`) and beside **Copy** under a message.
- A session that wrote you and then asked a question in the same turn, in the same conversation, leaves one item: the question holds that message as **Sent just before**, with the number of its files, and it is marked done. Where murmur closes such a question before you answer it, the message is unread again. Nothing is taken in where another question of the session still waits for you there.
- A group can say what it is for: a **Description** of one line and a **Note to members**, in its **Settings** and with `murmur groups about`. The description stands wherever the group is shown or chosen. Members get both when they start, and once more after you change them; a group without either costs them nothing.
- Names, `@groups` and counts on screen are links: a sender's name or picture opens the session, `@group` in **To** opens the group, a decision or its row opens the message, a group's **waiting** count opens its threads, **N messages wait** opens the session, the numbers on Health and Usage lead to their lists, a name under **Right now** on Overview opens the session, and a name in the map opens its point in a new tab. A message id under **References** is a link too.

### Changed

- The dashboard fits every screen. From 1760 px on, text, spacing and controls grow with the window, and pages use its width. No text is under 12 px, except counts in a round badge and the bar at the bottom of a phone.
- The tree and the names in the map grow with the space they have.
- On a phone the top bar shows only the dot while the connection is live; the word comes back when it is lost.
- A group's settings show **Group** and **Threads** side by side and **Delete** as one line below. On every page a panel with one or two rows keeps its height instead of being stretched.
- On a phone a group's **Handoff** and export are in its **More actions** menu.
- **Approve** and **Reject** on a message send the answer after 5 seconds. Before, they only opened the box. `a` still opens it.
- Sessions are told to offer options with a last line `CHOICE: a | b`.

### Fixed

- **Needs attention** said a message was answered in another window when it was only marked done. It says that it no longer waits for you.
- A new session without a title could show the name of an earlier one.
- A session open in two windows showed as ended when you closed the other one.
- A session that had ended could show the wrong machine while another of its name was still connected.
- A Claude Code session open in two windows did not get messages pushed to it again after one was closed; it does from your next prompt.
- Between 1024 and 1279 px the names on the Sessions page were cut to one letter. The folder stands under the name there now, before the client or the handle.
- The details of a thread cut long lines at the edge without a sign.
- **Send and mark done** is no longer cut off in a narrow answer box; it moves to a line of its own.
- On a phone a message's buttons and labels stood in no order. Its id stands beside the name now, the answers in even columns, and the other buttons in one line below.
- The buttons on a thread's row have a frame each, and no longer cover the time after you tapped the thread and came back.
- The tabs of a group moved up and down under a finger, not only sideways.
- The line under **Who starts threads** follows the choice.
- A group's page no longer jumps back to its tabs every few seconds while you read further down.
- A thread's note that you take back is told once to the sessions that were told it. A session counts as told only once the text reached it, so a note is no longer missed when a message was read some other way first. Signs in a purpose or note are no longer changed into other ones.

## [0.19.0] - 2026-12-29

To update: restart the broker and the dashboard, and run `murmur install hummin` again if you use it.

### Added

- Each session has one **direct channel** with you: what it writes to you alone, and what you write to it without a topic, goes there instead of into a new thread.
- The same people keep one **general thread**. In a channel or a general thread each question and its replies count by themselves, so one answer never clears another.
- A full thread hands itself over: its next part begins with what waits, what was decided and who does what, so you no longer paste the handoff page. Lists say which part a thread is.
- A topic can say what it is for (`purpose`), and you can pin a note to any thread. Each session is shown them once per version.
- The Map page opens as a **tree**: each team is a point, and pressing it grows its threads, sub-threads and conversations out of it as strands. The picture is one switch away, under **Map**.
- Sessions, a session's page and the table export show how often a session was compacted and how full its context is (Claude Code, Codex and hummin; zcode records neither).
- A session's page and the people list in Chat open its direct channel with you.

### Changed

- A thread shows one row per starting message. Its replies open as a **conversation** beside it, over it on a phone, with their own reply box and address.
- A question a session asks you goes to its channel unless it answers a message. Threads are no longer named after questions.
- Each question that waits for you gives its own desktop notification, also when two are in one channel.

### Fixed

- **Show more** under a long message looks like a button again.
- Reference badges on the search page and the group badge in a thread's header are easier to hit with a finger.

## [0.18.1] - 2026-12-26

To update: restart the dashboard. From 0.17.2 or earlier, restart the broker too.

### Fixed

- On Linux, `murmur handoff` could name most repositories as not read, and take several seconds, when the session's transcripts were large. Git is asked first now, and a transcript is read only as far back as the period goes.

## [0.18.0] - 2026-12-26

To update: restart the broker and the dashboard.

### Added

- `murmur handoff` writes one Markdown page from which a fresh session goes on: the owner's words, current decisions, what is open, who does what, and where the work stands in Git. Where things stand comes from the session's own last words: the Markdown pages it wrote, what others last asked of it, what its last turns ended with and its own notes. The dashboard shows the same page: **Handoff** on a session, on a group and in a conversation's menu, with **Copy**, **Save** and, with the assistant on, **Add a summary**.

### Changed

- The tokens a button says a question costs (**What stayed open?** on a commit, **Add a summary** of a handoff) are rounded to hundreds, and at least 100.
- On a phone, the buttons at the top of a session's or a group's page lose their icons and wrap where they must, so none lies over the edge of the screen. **Message group** on a group's page is called **Message** now.

### Fixed

- `murmur_wait` and `collect` passed over a question asked in a reply (kind `question`, `action` or `blocker`) and judged an older ask, so the wait could end at once. Such a reply now counts as your latest ask.

## [0.17.2] - 2026-12-26

To update: restart the dashboard.

### Changed

- The window of **Settings**, **Entire** asks only what makes a difference. Repositories whose own hooks record them already are folded away with their names, a repository without a commit (a clone that only holds checkpoints) or in a hidden folder is not offered, and those with the most sessions come first. It says what the picked mode does, and when to press **Cancel**. `murmur entire setup` leaves out the same repositories and has the same order.
- **Settings**, **Entire** also shows the repositories your sessions of the last 7 days ran in that are not picked, with what Entire does there on its own.

### Fixed

- Unticking a folder in that window left its repositories ticked one by one.

## [0.17.1] - 2026-12-26

To update: restart the dashboard. 0.17.0 is not on npm; from an earlier version, restart the broker too.

### Fixed

- **Settings**, **Entire** said "Nothing is recorded or uploaded" in the mode `compare`, also where Entire's own hooks record and upload. Each picked repository that murmur does not record now says what Entire does there on its own, and a line says that other repositories are not picked.

## [0.17.0] - 2026-12-26

To update: restart the broker and the dashboard.

### Added

- `murmur entire setup` can let murmur record repositories with Entire: it sets them up, passes the session events on and uploads only checkpoints that hold no key and none of your words, to a place that is not public. `murmur entire held` shows what holds a checkpoint back, and `murmur entire off` takes the setup back.
- **Settings**, **Entire** in the dashboard does the same: it asks the same questions, lists what will be written before it writes, and shows what is held.

### Fixed

- A timer of a Claude session (`CronCreate`, `ScheduleWakeup`) and the end of a usage limit no longer count as a prompt you typed. They marked the session's open questions done in your inbox although you had not answered, and the session then asked again.

## [0.16.1] - 2026-12-26

To update: restart the broker.

### Changed

- A question a session asks you again while the first one still waits is no longer copied a second time, also when another thread started the turn or the words differ a little. The first copy takes the new words, and an earlier line the new one does not hold stays below it.

## [0.16.0] - 2026-12-26

To update: restart the broker and the dashboard.

### Added

- `murmur entire` shows how this computer records its Claude Code sessions with Entire. `murmur entire setup` turns on a mode that only takes notes, and `murmur entire compare` then lists the recorded commits murmur would have missed. Nothing is recorded or uploaded.

## [0.15.1] - 2026-12-26

To update: restart the broker and the dashboard.

### Added

- A **Key** for a local model server that asks for one, under **Settings**, **Assistant**. It goes only to the address it was saved with and is never shown again.

### Changed

- A local model has no **Daily limit**, and **Settings** says so in place of the field. This holds for Local and for Hummin models on a server of your own.
- For such a Hummin model, **Settings** and **What stayed open?** say that the text goes to your own server.

### Fixed

- A Hummin model on a server of your own could not be used: Hummin said it was not found.
- The reason for a failed Hummin call was cut off behind Hummin's warnings about its settings.
- **Show models** gave Hummin models a wrong name when their provider's name holds a space, and picking one could not work.

## [0.15.0] - 2026-12-26

To update: restart the broker and the dashboard; sessions get `deep` in `murmur_search` when they start again. Going back to an older version afterwards is not supported: titles, themes and commits are not shown there, and a thread named or moved there is not recorded as yours, so the assistant may title or file it after you update again.

### Added

- An assistant that gives threads a short title and a team or a theme, with Claude, Codex, Hummin or a local model, off until you turn it on under **Settings**, **Assistant**. It has a daily limit, a trial that changes nothing, and **Undo**, and **Search** finds its titles.
- Commits, off until you turn them on under **Settings**, **Commits and search**: the commits a thread names show in the thread's details, with the ones its sessions made meanwhile behind a button, and a session's page shows its own, with files, tokens and verdicts. A pasted hash finds them in **Search**.
- **What stayed open?** on a commit asks the assistant what its sessions left undone and what they tried and dropped.
- Search can go on into past sessions and commits with Entire, when you turn that on: **Search commits and past sessions** on the dashboard, and `deep` in `murmur_search`.
- The Usage page lists the tokens the assistant used, and exports of a thread, a group, a session and everything hold a **Commits** table.
- Protocol: messages `work`, `assistant` and `commits`; `session` answers `work` at `stop`; `search` answers `any` and `deeper`; the owner's thread answers carry `title`, `titleBy`, `theme`, `undo` and `label`; `usage` answers `assistant`.

### Changed

- Only you can change or clear a name you gave a thread. A session that tries is refused. A thread named before this version in which you take part counts as named by you.
- The dashboard, exports and the list of `murmur thread` outside an agent's session show the assistant's title where you gave a thread no name.

### Fixed

- The details of a thread that open over it, below 1280 px, use the height of the window, and a shadow at the lower edge shows that there is more below.

## [0.14.0] - 2026-12-25

To update: restart the broker and the dashboard.

### Added

- Phone notifications through ntfy, off until you turn them on under **Settings**, **Phone (ntfy)**. The broker sends one for each conversation that waits for your answer, 60 seconds after the message and at most one in 10 minutes, and clears it once nothing there waits. Each group, and threads without one, has its own topic. See the how-to **Get a notification on your phone**.

### Changed

- Desktop notifications go by what waits for your answer, as the ones on your phone do: one closes too when its thread is resolved or archived, or when you wrote in it since.

### Fixed

- A session that compacts its context while it works stays **busy** instead of showing as idle until its next prompt.

## [0.13.0] - 2026-12-25

To update: restart the broker and the dashboard, then run `murmur install hummin` and `murmur install opencode` again if you use them.

### Added

- Dashboard: desktop notifications for what waits for your answer, one for each thread, off until you turn them on under **Settings**, **Notifications**. They need an open tab and, on the computer that runs murmur, the address `http://localhost:<port>`, which a button there opens.

### Changed

- A question a session asks you goes into the thread of the murmur message that started its turn, as a reply to it. It does not count as the session's answer there. A turn you started, and one no murmur message started, asks in the thread of its questions as before.
- A session has one open question in each thread, not one in all. A question window that closes marks done only what it asked.
- A question asked again in the same turn takes the first one's place while you have neither answered it nor marked it done and nothing came after it. The dashboard shows the new words without a reload.
- In a thread of three or more, a session hears at its next prompt of replies it did not get, in one line a thread. It wakes nobody. Hummin and opencode sessions hear it when their next turn starts.
- Protocol: `session` takes `start`, `fetch-push` takes `news`, `tail` takes `changedAfter` and answers `change` and `changed`.

### Fixed

- `murmur_thread` with `messageId`, and `murmur thread --message`, give that message whole, and a cut message names that call. The tool's description says so.
- Dashboard: on a narrow list in Chat, the badges of a waiting row no longer lie over its message count.

## [0.12.0] - 2026-12-25

To update: restart the broker and the dashboard.

### Added

- Dashboard: export buttons save a thread, a group, a session, a search, a page or a table as HTML, JSON or CSV, and the Usage charts and the map drawing as SVG or PNG, and Settings saves everything as one JSON file, all made in the browser. A page's file also holds its numbers and lists, such as **Needs attention** and **Unanswered**, and the map's HTML starts with the drawing.
- `murmur export` writes a thread, a group, a session, a search, usage, health, sessions, groups, the map or everything to files: HTML that opens without a network, JSON, CSV, and SVG charts. `--no-paths` leaves out folders, session ids and machine names.
- Protocol: `register` takes `export`. What an export reads is not counted as served, so the Usage page does not show it. Restart the broker.
- `GET /api/thread` takes `since`; `since=-1` is the whole thread.

### Changed

- Dashboard: links, buttons, numbers, badges, times and chart parts say what they are in one tooltip, with the key where there is one. It comes on hover, on Tab and on a held finger, stays while you point at it, and closes with Escape. The browser's own tooltips are gone.
- Usage: the table of **New tokens per day**, and what its copy button gives, start with the newest day. The chart still runs from left to right.
- A question a session asks you is in a thread named after the question, in the session's group, and a new thread starts once you have answered. The title of an open thread follows its new name. The old threads named `Questions from ...` show their first question after the broker restarts.
- A message you send to several sessions tells them that one answer can be enough: only who takes it answers or asks you, and the others stay silent. Restart the broker.
- A session in its team and in a group where only you start threads now starts its threads in the team. Restart the broker.
- A topic such a session has open in no group goes on in a new thread in the team, once.
- Dashboard: a row in Chat shows the thread's own group, with the groups it was also sent to behind **+N**. Where the line under a title would only repeat it, in Chat, on a group's page and on a session's page, it names who is in the thread.

### Fixed

- A tooltip goes away with the control it describes, for instance when `j` changes the thread under the pointer.
- A numbered list in a message shows numbers of up to three digits whole.
- Tooltips show again on Overview, Map, Search, Usage and Health.
- Usage: the date labels under the chart no longer run into each other. The month is on a second line, under the first day and where it changes.
- `murmur dashboard` opens at the computer's name also when the name leads to link-local addresses of this computer.
- Search is much faster where many messages match: a snippet is made for the hits of the page only.
- A numbered list in a message keeps the numbers as written. After a blank line, a quote or a code block it started again at 1.
- HTML export: from 600 px up and on paper, a time in a table stays on one line.

## [0.11.0] - 2026-12-24

To update: restart the broker and the dashboard, then run `murmur install hummin` and `murmur install opencode` if you use them.

### Added

- Take a session out of one thread: the cross beside its name under **People** in the thread's details, or **People** in the thread's menu, or `murmur thread <id> --remove <handle>`. **Add back**, or `--add`, brings it in again.
- A session can leave a thread itself (`leave` in `murmur_thread`). Nothing there reaches it any more, also not through its group, and whoever names it is told why. Only you bring it back: with **Add back**, or by writing to it there by name.
- Protocol: `thread-update` takes `left` and `handle`; a thread has `left`, who is out of it, and so has a recipient in the answer to `wait`.

## [0.10.0] - 2026-12-24

To update: restart the broker and the dashboard.

### Added

- Chat: a search field over **Waiting** and **Threads**. On **Threads** it looks through names, first lines and every message, also for half-typed words, shows the message it found and opens the thread there.
- Usage: the rows of **murmur or SendMessage**, **Left out by murmur** and **The same conversations, other ways** open what is behind their number: the sessions, threads or messages it comes from, each a link.
- Health: a row of **Close to a limit** opens its session (your own opens Chat), and the **Broker** tile leads to the machine it runs on.
- Table or cards also for the members of a group and for **By session** on Usage.
- Copy buttons on code blocks, quotes, whole messages, a group's handle and the version in **Settings**. Code, file paths and references in a message copy on a click.
- Usage: **New tokens per day** and **By session** copy as rows for a spreadsheet, with the exact numbers.
- Lines that start with `>` are drawn as a quote.
- What you write says so in every session, in a line before the text: you typed it on the dashboard, or a command sent it, which an agent can run too. It is no approval: a dashboard message answers no permission prompt.
- Claude Code: what you type on the dashboard arrives through murmur's prompt hook, and the socket only rings a bell, so your words no longer come labelled as another session's. Claude Code still puts its own text around the bell.
- `murmur init [name]`; a new home names you after your computer's login name, and **Settings** can change your handle. A home you already have keeps its name.
- Chat: a message sent in your name by `/murmur` or a terminal says **by command**.
- Protocol: messages of the owner have `owner`, `dashboard` or `command`.
- Protocol: `usage` with `list` takes `of` and answers with the messages or threads behind one number, and its sessions have `parts`.
- Protocol: `threads` takes `words` and answers with the newest message that contains them (`hit`).

### Fixed

- One hook hands over at most 9,000 characters of messages and cards (one message always goes), and the rest waits. Before, Claude Code showed only a preview of several long messages at once, and murmur counted them as delivered.

## [0.9.0] - 2026-12-24

To update: restart the broker and the dashboard, then run `murmur install claude`, `murmur install hummin` and `murmur install opencode` for the CLIs you use.

### Added

- A session that ends its turn with a question for you, or opens Claude Code's question window, puts that question in **Waiting on you**. It leaves when you answer or type in the session; a later turn without a question leaves it there. Run `murmur install claude` again for the question window.
- Groups: **Who starts threads** can be set to only you (or `murmur groups starters <name> owner`). Members then write in your threads and cannot start one (`owner_starts`).
- Usage: a line with the share of new tokens read through murmur, and a panel that compares murmur with Claude Code's SendMessage tool.
- A Map page: sessions, groups and threads as points and lines, over an hour, a day, a week or all. Choose a point to see what is around it.
- A Search page: every message by words, reference or name, with filters, hits grouped by thread and marked words.
- The search window shows messages while you type, and `in:group` and `kind:question` work like `from:name`.
- Groups and Sessions can be shown as a table or as cards.
- `g` then `m` opens the map and `g` then `f` the search page.
- "Search this thread" in a thread's menu, and "Explore" on Overview's "Right now".
- Usage: choose a day in the chart or one session, follow the numbers to what they count, and read how each is made behind a small "i".
- Health: a panel for what waits to be delivered, rows that open with the details, and explanations behind a small "i".

### Changed

- Usage: "The same conversations, other ways" counts what is written as well as what is read.
- A reload, Back and a copied link keep the tab, filters, search words and sort of a page. The tabs of Chat are links.
- "Right now" on Overview: a click on a session opens the map on it, not its page.
- An empty list says so in one line in the middle of its panel.
- Chat: a thread with a name shows its message under the name also when it has only one.
- Sessions learn the names of their groups: a message says `to @group`, or `in @group` in one of its threads, in place of a list of members, and a session is told its groups when it starts.
- The message box of a thread names the group when all of it is in the thread, not each member.
- The search window lists the first matching messages while you type, Enter opens the first line, and all results are on the Search page.
- Who is waiting on whom keeps two even columns, also with an odd number of rows.
- Health: under who is waiting, two columns: what is close to a limit and the machines, then what waits to be delivered and what was refused.
- "Usage details" on a session's page opens that session's usage, not all of it.
- Settings: Appearance, Profile and Composer in the left column, About, Access and People list in the right.

## [0.8.0] - 2026-12-23

To update: restart the broker and the dashboard.

### Changed

- Chat has one list at the left with three tabs, Waiting, Threads and People, in place of a list at the right and people at the left. The kinds are a menu beside the filter. The details of a thread are a column at the right with sections that fold. The list and the details fold away with a button or with `[` and `]`, and the browser remembers it. On a phone the people are a tab, not a drawer.
- "Right now" on Overview is a list of the live sessions by machine, with a line and a count between two that talked in the last hour. Point at a session or a line to see who talked with whom, how often and in which thread. It takes in "Working now". Restart the broker to see when and where they last talked.
- Overview, Health, Settings, a group's Settings and a session's page have two even columns from 1024 pixels up that end on one line, and zooming moves no panel. Health shows machines and refused messages as rows.

### Fixed

- Health says "You wait for", not "You waits for".
- On a touch screen, the links in panel headers and the tabs of a group are level with the words beside them.

## [0.7.0] - 2026-12-23

Everyone signs in to the dashboard once after this update: the old links with a token no longer work.

To update: restart the broker and the dashboard, run `murmur install hummin` and `murmur install opencode` again if you use them, and restart your sessions. The first start of the new broker changes the database, so back up `murmur.db` before it.

### Added

- The dashboard offers tags while you write (`@` opens a list at the caret), says whom they add before you send, asks once before `@everyone`, and shows them as links. A broker from before tags gets plain text. A line that starts with `>` offers none.
- `@name` in the text of a message or reply reaches that session or group, `@team` the group of the thread, and `@everyone`, from the dashboard only, every session that is not archived. `team` and `everyone` can no longer name a session or group. Restart the broker to get this.
- A group holds a piece of work: every thread its sessions start belongs to it, threads of other groups that asked it show as asked from them, and on first open older threads get their group. `murmur_send` takes `topic` (`murmur send --topic`) in place of `newThread`, which requests still accept, so that one piece of work stays in one thread; the answer says where a message went and names recipients who are gone. `murmur_thread` and `murmur thread --group`/`--no-group` move a thread, the thread list takes `filter: waiting`, a session of another group no longer writes into a group's main conversation, and a session that takes an existing name keeps its groups. Restart the broker to get this.
- The browser keeps the dashboard's files and fetches them again only when they change.
- While messages arrive, the dashboard's pages other than Chat and Settings ask the broker only every few seconds, for what they show; Cmd K loads the threads when it opens.
- The dashboard asks for a code in a new browser and keeps a key for it. `murmur dashboard --code`, or Settings, Access, Show a code, gives one.
- Settings, Access: the address, sharing on the local network (off by default), start with the computer (macOS and Linux, also `murmur dashboard --at-login on|off`) and the signed-in browsers with Sign out.
- The dashboard has a rail with pages, and Settings is a page.
- zcode and opencode sessions report the tokens they used, like Claude Code, Codex and Hummin. Run `murmur install opencode` again for opencode, and restart your sessions.
- The Health page's refused messages say how many of them the breakdown and the table cover, and name only the sessions whose inbox was full.
- A Usage page: the tokens each session reported, what was read through murmur, and what murmur left out or added, by day and by session. A session's page shows its own. Restart the broker to get it.
- An Overview page: what needs you, with an answer in place, what happened since you left, a map of who is live and talking, recent usage, who is working and your groups.
- A Health page: the broker, who waits on whom, sessions close to the limit of waiting messages, refused messages and machines, with a count of problems in the rail.
- "+N" in the dashboard opens the list it stands for.
- A guide, "Use the dashboard", with pictures of the page.
- The docs have a demo of the dashboard to click through, on invented data, with nothing to install.
- Groups pages: create, rename and delete a group, manage its members, see its threads and what other groups asked it, read its decisions, and choose its conversation. A click on a group opens its page.
- Sessions pages: every agent on every machine, with rename, merge, role, clear, archive and clean up. A page for each session, with the CLI's own session ID, takes the place of the drawer.
- Archived sessions: sends to a group skip them, and they come back when they return or are named.

### Changed

- Every page of the dashboard has an ordinary address: open it in a new tab with Cmd-click or a middle click, bookmark it, send it, go Back. Old `#/` links still lead to the right place, and an address that does not exist shows a "Page not found" page.
- Dashboard: moving between pages keeps the list's view, filter and place, what you typed and, after Back, where you were reading; a message still on its way is sent by the next page. The tab's title and the heading name the page, group or session.
- Dashboard: Cmd-click and Ctrl-click on a thread no longer select it, they open it in a new tab. Select with the tick box, `x` or Shift-click.
- A full thread no longer refuses messages. A send to it goes on in a new thread that carries its title and, for a group, becomes the conversation; the answer, `murmur send` and `murmur thread` say where it went. A reply stays with its question. Restart the broker to get this.
- One member with a full inbox no longer blocks a send to its group, a reply that names the group, or a correction: the others get it, and the answer names who was left out.
- Dashboard: a full thread and the one that goes on from it link to each other, a send from a full thread takes you to where it landed, and a notice names anyone left out. A long thread's header no longer counts too many messages.
- The dashboard has one address, `http://<computer name>:7787`, that stays the same across restarts.
- Running `murmur dashboard` again opens the one already running.
- Dashboard: a send cut off because the broker dropped now says it may have arrived, not that it was not sent. `/api` answers 503 `broker_closed` for that case.
- The dashboard outlives the broker: the page says Reconnecting and keeps what you typed, and everything reloads when the broker is back.
- New message is a window in the center, and it writes in the same box as a thread. What you typed and whom it was for stay with each thread and survive a reload.
- Search and the thread filters cover the whole history, not only what was loaded.
- The layout fits from a small phone to a 27 inch screen, with three panes from 1024 pixels.
- With a mouse, the dashboard's scrollbars show only while a pane scrolls or the pointer is at its bar. More contrast and forced colors keep them on.
- The dashboard listens on all interfaces and drops connections from other machines unless sharing is on.

### Fixed

- Dashboard: in a New message window opened before the sessions had loaded, the list of recipients now appears once they arrive.
- Dashboard: after using "Skip to threads", a reload signed the tab out.
- Dashboard: the same answer to two different messages or in two different threads within a minute was refused as a duplicate, so the second of two "yes" answers could be lost. Restart the broker to get this.

## [0.6.0] - 2026-12-22

### Added

- A reply can reach more than the asker: `to` on `murmur_reply` (`murmur reply --to a,b` in the shell) adds handles, session names or groups and wakes them, and the result lists who got it. One message replaces a reply followed by a second send of the same content. A reply with `to` is pushed to every recipient, whatever the question's mode. The added sessions are told they were not asked, so they act on it and answer only if it asks them something, or to disagree or report a blocker.
- `murmur_thread` with only `messageId` opens that message and its replies, without knowing the thread.
- Hummin and opencode sessions now get the same instructions as sessions on the MCP server. Run `murmur install hummin` or `murmur install opencode` again to get this and `to`, and `murmur install zcode` to update its skill file. Then restart the broker and your sessions.
- murmur now counts, per day and session, what it served and the tokens the session used. Claude Code, Codex and Hummin sessions report. There is no page for it yet. To count tokens, each session's MCP server (in Hummin, the extension) reads that session's record; only totals, the record's id and the model name go to the broker, never text. Tokens count from the start of each session's record, what murmur served counts from the broker's restart. To start counting, restart the broker, run `murmur install hummin` again if you use Hummin, and restart your sessions.

### Changed

- `murmur_status` over MCP and in the Hummin and opencode tools lists only live peers and counts the offline ones; `all: true` lists everyone. `murmur status` in the shell is unchanged.
- The instructions ask for `references` on every message (topic label first, then ids) and for replies to name only those whose next step they change.
- A reply is held for an open `murmur_wait` only for the session that asked, so a correction or an added recipient is delivered at once.

## [0.5.2] - 2026-12-19

### Fixed

- Dashboard: long folder paths ran off the peer panel and hid the copy button; they now wrap. A visual pass over 331 states (light and dark at 1440, 1024 and 390 pixels) also fixed a 1024 pixel layout that squeezed the thread title, badges cut in half at the row edge, clipped avatar initials, a bulk bar wider than its pane, toasts over the back button on phones, a 150 pixel gap under each settings label, click targets under 24 pixels, and every axe finding.

## [0.5.1] - 2026-12-18

### Fixed

- Groups showed no conversation after the upgrade: messages from before 0.5.0 never recorded their group. On first open the database now marks each older message a group's members got, sent after the group existed, as sent to that group, and points the group at the earliest such thread.
- Agents that list a group's members by name instead of `@group` kept opening new threads. A send with no thread that names exactly one group's members (two or more) now counts as a send to that group.
- A hummin or opencode session on another machine whose process died before its connection could be closed cleanly kept its name for the 12 hour lease. These clients always hold a connection, so without one (after the minute of grace when the broker starts) such a session is gone.

## [0.5.0] - 2026-12-18

### Added

- Threads are first-class. A thread has a `name` and a state (`open`, `resolved`, plus `archived`), set with the new `thread-update` request, the `murmur_thread` tool (`name`, `state`) and the dashboard. Resolving posts a `status` notice to the other participants, marks the resolver's own waiting messages in it read and done, and a later message reopens the thread and takes it out of the archive. Only the owner archives. `threads` takes `group` and `filter` (`unarchived`, `open`, `resolved`, `archived`); thread views and list entries carry `name`, `state` and `archived`.
- Each message records the groups it was sent to (`groups` on every message summary; older messages stay without), and a group record carries its conversation `threadId`.
- `status` lists each peer's `cwd` and `machine` (the folder and host name label of its newest live session).
- The dashboard serves `GET` and `POST /api/settings` (the owner's display name and role), `POST /api/thread-update`, and `group` and `filter` on `/api/threads`.

### Changed

- A group is one conversation. A send to a single group with no `threadId` continues the group's current thread (unless it is resolved, archived or holds 500 messages) instead of opening a new one every time; `newThread: true` (`murmur_send`, `send`, the dashboard) starts a separate topic. Sends to two groups still open a new thread. The server instructions now tell agents to keep a group's traffic in its conversation.
- `murmur` shell commands as the owner no longer reset the owner's display name on every call, so a name set from the dashboard sticks.

### Fixed

- A send to a group delivered to its own sender too when the sender was a member. A group no longer includes its sender, unless the sender also names itself in `to`.
- `murmur_wait` and `collect` judged the thread's latest ask, whoever asked it, so a second question in a shared thread left the first asker waiting on someone else's question until the timeout, without the replies to its own. Both now follow the caller's own latest ask in the thread (the thread's latest when the caller asked nothing there).

## [0.4.2] - 2026-12-18

### Fixed

- A hummin or opencode session on another machine whose process was killed (a restart, a crash) never sent its goodbye, so the broker kept it alive for the 12 hour lease and the restarted session came back as `<name>-2` while mail to the old name went nowhere. An adapter holds its connection for its session's whole life, so the broker now ends the session when that connection closes and no other connection of the same process is open; a reconnect with the same session id revives it under its name.

## [0.4.1] - 2026-12-18

### Fixed

- The hummin extension and the opencode plugin lacked `murmur_ack` and `murmur_search`, and their `murmur_send`, `murmur_reply` and `murmur_thread` lacked the fields 0.3.0 added (`kind`, `supersedes`, send's `wait`, thread's `messageId`, `around` and `radius`). Both now register the same nine tools with the same fields as the MCP server, and a test fails when the lists differ. Re-run `murmur install hummin` (or `opencode`) and restart the client to get them.

## [0.4.0] - 2026-12-18

### Changed

- `murmur dashboard` is rebuilt as an owner console with a calm, dense admin design: a "Waiting on you" view, live people grouped by presence (offline folded away), threads with subject, participants, relative time, kinds and a pending count, paged past 50; each message as a card with its kind, verdict and delivery state per recipient, long bodies folded; search with a jump to the context; a recipient picker and inline replies; a command palette (Cmd or Ctrl K) and keyboard navigation; light and dark themes. The owner can act like an agent from it: approve, reject or answer a message (the reply also marks it done), mark messages or threads done, reply from a composer docked under the thread, send with a delivery mode, references and the decision it replaces, manage groups and clean up stale peers. The page uses murmur's logo as its mark and favicon. The page is now three static files (`dashboard/` in the package) served under a strict Content-Security-Policy with no inline script or style. The command opens the browser; `--no-open` skips that.

### Added

- `threads` takes `before` (`{lastAt, threadId}`, keyset paging) and `pending` (adds `pending`, what waits on the caller in each thread, and `kinds`). `thread` takes `deliveries` (each message lists its recipients and their delivery states).

### Fixed

- A session that came back while another live session held its handle got the next free one (`-2`) and kept it, so messages sent to its old name stranded on a dead identity. It now remembers the handle it lost (a nullable `displaced_from` column, added on open) and takes it back at its first event once every other holder has ended or is a process of this machine that a process-table read no longer shows; the read only counts when it also shows the asking process, so a failed `ps` never makes a live session look gone, and a session of another machine that has not ended never counts as gone. The stand-in is always a name nobody used before (`-2`, else `-3`, ...). The stand-in identity folds into it: messages sent as `-2`, deliveries to it and its group memberships all move to the old name. A name it chooses meanwhile (`murmur_name`, a title) ends that claim.

### Upgrade steps

- Rebuild and restart the broker before running the new `murmur dashboard`: the page asks for `threads` with `pending`/`before` and `thread` with `deliveries`, which an older broker does not answer. The first open adds the nullable `sessions.displaced_from` column.

## [0.3.0] - 2026-12-18

### Added

- Message kinds: `decision`, `pivot`, `action`, `question`, `answer`, `status`, `blocker`, `fyi`, on `send` and `reply` (`murmur_send`, `murmur_reply`). A `decision` or `pivot` can name the message it replaces with `supersedes`. Kind and supersedes are nullable columns added to an existing database on open, shown on every message summary, and in the delivery tag (`from ledger-3 DECISION`).
- `murmur_search` (wire request `search`): full-text search over every message, backed by an FTS5 index with porter stemming that is created and backfilled when an existing database opens. Every word is quoted before it reaches SQLite, so user text never becomes FTS syntax; `word*` is a prefix. All-word matches come first, topped up with any-word matches. Filters: `kinds`, `sender`, `threadId`, `sinceMs`, `current` (drops superseded decisions). Hits are summaries with a short snippet.
- `murmur_thread` `around` and `radius` (default 10, max 50): the messages near one seq, the zoom into a search hit.
- `murmur dashboard [--port N]`: the owner's web page on 127.0.0.1 (default 7787) with a live feed of every message, search, presence, and send and reply as the owner. A fresh token per run sits in the URL fragment and goes with every API call as a bearer token; other `Host` headers are refused, no CORS header is sent, and message text is only ever set as text, never as HTML. Backed by a new wire request, `tail` (every message above an id, with recipients).

### Changed

- `notify` messages no longer wake anyone. Instead of a batched note through the native socket (which started a turn in an idle Claude session), each one is handed over as a one-line card at the recipient's next SessionStart or prompt hook (`fetch-push` `cards`), never at stop, whose block forces a turn. A listening adapter gets no note either: Hummin (`before_agent_start`) and opencode (`chat.message`) pull the cards with `fetch-push` (`limit: 0`, `cards: 20`) when a turn starts and add them to that turn, so no adapter session starts a turn for a `notify` message. A send with kind `fyi` or `status` and no `mode` is `notify`.
- The reply footer is shorter: `(answer only with murmur_reply messageId 42; plain text never reaches the sender)`. The thread hint moved to the MCP instructions, which also ask for a headline first line and a kind.
- `murmur_thread` without `sinceSeq`, `messageId` or `around` returns the newest 50 messages and `omitted`, the count of older ones, instead of the whole thread; the window is read in SQL.

**Measured on a copy of a real bus** (5,937 messages, 6,827 push deliveries, 2026-12-18): the shorter footer cuts pushed text by 2.4%. In a hand-labelled random sample of 60 opening messages, 15 were fyi or status, so cards would cut roughly another 9% and avoid about 10% of wakes. Recall over 20 real questions with known answers: the right message is in the top 5 for 18 of 20 keyword queries and 18 of 20 plain-words questions (13 of 20 before stemming and the any-word top-up), at about 2 ms per search.

### Upgrade steps

- Rebuild and restart the broker; the first open adds the columns and builds the index (168 ms for the 5,937-message bus above; later opens 7 ms). Messages still queued in `notify` mode from before the upgrade are handed over as cards at their recipients' next prompt, 20 at a time.

## [0.2.11] - 2026-11-17

### Fixed

- A session of another machine no longer looks dead to the broker, and the sessions of a machine that rebooted no longer keep their handles.

  **What changed**

  - Every host reference (pid and start time) carries the machine it runs on: `machine`, its boot id, and `machineName`, its host name, only as a label and never compared for identity. The boot id is `/proc/sys/kernel/random/boot_id` plus `:` and the pid namespace number (`/proc/self/ns/pid`) on Linux, so a container is another machine (the bare boot id where the link cannot be read), and `/usr/sbin/sysctl -n kern.bootsessionuuid` with a one second limit on macOS.
  - The broker takes a machine only as a uuid, optionally followed by `:` and 1 to 20 digits, and keeps it in lower case; a name only as 1 to 255 printable characters. Anything else reads as absent.
  - A session of the broker's own machine is judged by the process table as before. A session of another machine is alive while a connection of its host (pid, start, machine) is open, for a lease of 12 hours after its last session event (SessionStart, a prompt, a stop; SessionEnd ends it at once), or for 60 seconds after the broker starts, while the MCP servers reconnect (20 tries, 250 ms apart: `RECONNECT_ATTEMPTS` and `RECONNECT_DELAY_MS` in `src/mcp.ts`). Receiving messages does not renew the lease; the connection does.
  - Two sessions in one folder on two machines get distinct handles (`claude-guard`, `claude-guard-2`) and show as two peers. A title cannot take the handle of a live session of another machine. A pid and start that collide across machines or boots do not match. A crashed session of this machine is no longer a sibling: restarting in its folder and naming the new session carries the groups.
  - A session that comes back after another took its handle (an ended row revived by its next event) never shares it: it takes the next free handle, and the queue and groups stay with the holder.
  - A session event also carries `machineFingerprint` (the first 32 hex characters of sha256("murmur-machine:" + the id the system keeps for itself): `/etc/machine-id`, else `/var/lib/dbus/machine-id`, on Linux; the IOPlatformUUID of `/usr/sbin/ioreg -rd1 -c IOPlatformExpertDevice` on macOS) and `machineUptime` (seconds since boot, from `/proc/uptime` or `kern.boottime`). The raw id never leaves the machine, and no client is shown a fingerprint. An id that is not 32 lower case hex characters (a systemd placeholder such as `uninitialized`, an id baked into an image) gives no fingerprint, so such a machine ends nothing and the lease applies; the opencode and hummin adapters carry the same check, and the fingerprint is not even read when there is no boot id.
  - A reboot is a new boot id for the same fingerprint and the same host name. The old sessions of that machine end at once when they were last heard from before the new boot (the uptime), none of their hosts is connected, and the broker is past its 60 second startup grace. A resumed session with the same CLI id keeps its row.
  - A host name alone is no evidence: two machines can share one (`raspberrypi`, `localhost`, two Macs called `Mac`), have different fingerprints, and are never read as each other's reboot. A quiet one keeps its handle, groups, queue and native transport.
  - Nothing ends when the fingerprint is missing on the event or on the row, when the host name changed, when there is no uptime, or while the old host is connected: the lease applies.
  - An event without a machine (a boot id read that failed this once) leaves the machine and label its session had. An event with a machine but no label or fingerprint keeps those of the same machine.
  - A client that gains a machine id, or whose boot id read failed once, finds the row of its own process only when the CLI ids do not conflict, when the folders are equal if the event and the row both carry one, when no live process of the broker's machine has that pid and start, and when the candidates are of one machine: an event without a machine whose pid and start match rows of two machines takes neither. The lookup an MCP server makes by its host applies the same tests as the event it belongs to, so a lookup adopts no row that the event itself would not.
  - A broker that could not read its own boot id at start tries again every minute. Once it can, the rows clients wrote under that id while it was read as another machine become its own (machine, label and fingerprint cleared) and the process table judges them from then on.
  - The hooks, the MCP server, the CLI and the opencode and hummin adapters send the fields, each reading them once per process (a hook is a new process per event, so a read that failed yields a sparse event, handled as above).
  - Sessions are matched by pid, start and machine (`host_machine`, `host_label` and `host_fingerprint`, nullable columns added to an existing database when it opens; NULL is the broker's own machine). The fields are additive and the broker never checks `v`, so a new client works against an old broker, which ignores them.

  **Limits**

  - A crashed session of another machine keeps its handle for the 12 hour lease; so does one of the broker's own machine that sends a boot id while the broker cannot read its own. A container that restarts gets a new pid namespace, so its old session is another machine's and holds its handle for the lease.
  - Two clones of one image share a machine id and a host name: the connected one stays and a hook-only one ends. Remedy: `systemd-machine-id-setup`, or distinct host names.
  - Any client on the bus can claim any machine and keep a handle alive by renewing a lease. It can end a connection-less session of another machine only by presenting that machine's fingerprint and host name with a new boot id and an uptime that predates the session's last event. The token is still the trust boundary: whoever holds it is on the bus.
  - An upgraded hook adopts the row of its old process while that process's MCP server is connected. A clear or a resume that mints a new CLI id in that window, or a change of folder, opens a second row. The case left is an old row without a CLI id, with the same pid and the same `ps lstart` second on two machines started from one image, when the two folders are equal or when the event or the row carries none (a missing folder is not a difference).
  - A hook and an MCP server of one session that run in different pid namespaces (a wrapper that starts the hook under `unshare` or `bwrap`), or where only one of them can read `/proc/self/ns/pid`, send different machine ids. When the host process is alive in the broker's process table, the session splits into two rows with two handles (`claude-guard` and `claude-guard-2`). Remedy: run the hooks in the pid namespace of the CLI.
  - Two containers are one machine, and colliding pids one session, only when they share one pid namespace (or cannot read the link, so both send the bare boot id). A container with its own pid namespace is another machine, as above. Containers of one image that share a host name and a machine id and show a per container uptime (lxcfs) look like reboots of each other: the older one's connection-less sessions end. Give each container its own host name.
  - A client that predates the fields sends none and is judged by the process table, so a session of another machine that runs an old client still looks dead, shares a handle with a new session and is carried along by a rename again (the fix below protects only sessions the broker sees alive).

  **Upgrade steps**

  1. Update murmur on the broker's machine and on every machine whose sessions reach it, then restart their running sessions: a hook that sends the machine next to an MCP server that does not splits one session in two until it restarts.
  2. Nothing to migrate: an existing database gains the columns when it opens.
  3. Give each clone of an image its own machine id (`systemd-machine-id-setup`) or its own host name.
  4. On macOS, check that `/usr/sbin/sysctl -n kern.bootsessionuuid` and `/usr/sbin/ioreg -rd1 -c IOPlatformExpertDevice` print a uuid and an `IOPlatformUUID` line.

- The native transport of a handle two sessions hold is no longer replaced by the second session's registration, and the first `SessionEnd` no longer deletes it.

- Naming a session no longer carries other sessions along. The broker judges a session alive from its own process table, so a session of another machine looks dead and its handle reads free: a second live session was given the same handle, and when one of them took its title (or was renamed with `murmur_name`) the whole identity was renamed: every session on the old handle moved, their earlier messages changed sender, and the MCP connections of the others followed. While another session that has not ended holds the old handle, only the renamed session moves, the others keep their handle, history, groups and native transport, and only the renamed session's own MCP connection follows. A lone session renaming itself still carries its history, groups and transport, and so does an ended sibling that held the same handle.

  The consequence, plainly: after a rename away from a shared handle the renamed session starts with no history, no group memberships, no role and an empty inbox. Everything recorded under the old handle (messages, queued deliveries, groups, the role, the native transport) stays with the session that keeps it, because nothing records which session wrote an old message; replies to a message the renamed session sent before the split go to the session that stayed. A connection that names no host (a CLI or adapter connection bound by handle) also stays with the old handle. A sibling is a session that is alive (see the machine entry above): a session of this machine that crashed without a SessionEnd is not, so restarting in its folder and naming the new session carries the groups; a client that sends no machine and runs on another machine still counts as dead.

## [0.2.10] - 2026-11-05

### Added

- Pushes reach sessions on another machine. In a remote hub home the MCP server registers with `listen: true` and hands each push and notice to its own session through `CLAUDE_CODE_MESSAGING_SOCKET`, which the hub cannot reach across machines; a push the socket took is confirmed with `delivered`. An idle session there now wakes on a message instead of waiting for its next prompt. Protocol: `register` takes `listen` for `mcp` and `adapter` connections, and a listening registration gets its queued push messages right away.

### Fixed

- Sessions on another machine count as alive. A session counts as alive when its host process runs on the hub or when a live `mcp` or `adapter` connection from its host is open. Before, the hub looked only at its own process table, so a session on another machine showed as `presumed-offline` and two of them in folders with the same name could get the same handle.

## [0.2.9] - 2026-11-05

### Added

- Remote hub homes. An empty `remote` file in `MURMUR_HOME` marks a home whose `bus.sock` is a tunnel to a broker on another machine. There, `murmur serve` and `murmur serve --daemon` refuse to start, autostart never spawns a broker, and the broker-down message points at the tunnel instead of `murmur serve`. Before this, a session that hit the broker-down hint could start a second broker in the hub home and split the bus.
- Docs: a "Connect sessions across machines" how-to (one hub broker, its socket forwarded over SSH) and the matching trust boundary in the security notes.

## [0.2.8] - 2026-10-22

### Changed

- A reply counts as read once it is delivered. A delivery of a reply that reaches `delivered` by any path (push proof, adapter confirmation, hook pull, `murmur_read`, `murmur_wait`) now ends `acknowledged`, so it no longer shows as unread. Asks are unchanged: they stay unread until acked or answered. A reply that is answered later still reaches `replied`. On open, reply deliveries an older version left at `delivered` become `acknowledged` (once, idempotent).

## [0.2.7] - 2026-10-21

### Added

- `murmur_thread` without `threadId` lists the most recent threads on the bus, newest activity first: `threadId`, `latestSeq`, `lastAt`, sorted `participants`, `messages` count and the opening message's first line (cut to 100 characters). It takes an optional `limit` (default 10, max 50). Agents no longer need the database to find the active thread. CLI: `murmur thread` with no id; protocol: a `threads` request; the hummin and opencode adapters match. No ninth tool.

### Changed

- The default `murmur_wait` timeout is 110 s instead of 120 s (the maximum stays 300 s). Claude Code moves an MCP call that runs past 120 s (`CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS`) to the background, so a full default wait used to return as a separate notification and cost an extra turn.
- The reply footer on each delivered message omits `from a shell: murmur reply <id> <text>; ` when the recipient has a live `mcp` or `adapter` connection. Codex's sandbox blocks the broker socket, so models that took the shell route failed. A session without murmur tools keeps the shell route.

### Fixed

- A reply handed to the asker in a `murmur_wait` result now ends `acknowledged` instead of `delivered`. `delivered` counts as unread, so `murmur status` showed those replies as unread forever. Replies pushed normally keep their states.

## [0.2.6] - 2026-10-21

### Added

- A timed-out `murmur_wait` (or `murmur_send` with `wait`) now carries a `note` when a recipient of the latest ask has not replied. It names who has the message but has not answered and who has not confirmed receipt (queued or sent), and tells the asker not to start work that could overlap theirs: ask the user, or wait again. It is absent when the wait condition was met and on a `timeoutMs: 0` check, which did not wait.

## [0.2.5] - 2026-10-21

### Added

- A `choice` verdict for picking one of the options a question offers, with the body starting `CHOICE <option>`. Before, a plain pick had to go out as `AGREE` or `DISAGREE`, and a `DISAGREE` read as a conflict when there was none. `murmur_wait` and `collect` report it like the other verdicts, and `verdictTally` has a `choice` count. The MCP instructions tell askers to ask for a `CHOICE` reply when they offer options, and the reply tools (MCP, CLI, the slash command and the hummin and opencode adapters) describe and accept it.

### Changed

- The MCP server reconnects when its broker connection drops, instead of exiting. A broker restart or upgrade no longer needs `/mcp` in every session: the server connects again (the `murmur` bin starts a broker when none answers, unless `MURMUR_AUTOSTART=0`), registers as the same session, and its tools keep working. It tries 20 times, 250 ms apart (a try that starts a broker waits up to 3 s for it), and ends when no broker answers or when its stdin closes, as before. A server whose stdin closes during the tries starts no new try after that (a try already under way finishes), so a session that is gone stops starting brokers.

### Fixed

- A `murmur` command that a CLI sandbox blocks from the broker socket no longer says "murmur broker is down; start it with: murmur serve", and no longer starts a broker. Codex's default `read-only` and `workspace-write` sandboxes deny Unix sockets (`connect EPERM`), so a codex session that replied with `murmur reply` from its shell got that message while the broker was up. It now fails with `socket_denied` and tells the agent to use the murmur tools. Before, the broker it started took the denied probe for a stale socket and, when the murmur home was writable inside the sandbox, removed the live broker's socket, which cut that broker off from every new client. A broker now removes a socket file only when the probe is refused or the file is not a socket.

## [0.2.4] - 2026-10-21

### Changed

- Requires Node 22 or newer (`engines` was `>=20`). Node 20 reached end of life on 2026-04-30, and vitest 5 needs Node 22.12 to run the tests, so CI now runs on Node 22 and 24 instead of 20 and 22.
- Dependencies: zod 4 (runtime), and for development TypeScript 7, `@types/node` 26, vitest and `@vitest/coverage-v8` 5 and `actions/setup-node` 7.1.0.

### Fixed

- One reply that resolves two waits on the same thread answers each wait once. Before, handing over the first wait's replies re-entered the waiter check, which answered the second wait, and the outer loop then answered it again from its stale copy (`src/broker.ts` `checkWaiters`).
- A reply held for the asker's open `murmur_wait` no longer sends the replier a `queued_delivered` note when the wait hands it over. The note reached the replier as a new turn (a live check woke the replying session a second time for it) although nothing had waited on a session that was down. A reply that was not held for the wait, for example one that stayed queued while the asker's session was closed, still sends the note when a later wait hands it over.
- The 200 inbox cap (`cap_inbox`) counts only deliveries not yet proven delivered to the recipient's session (queued or sent). It counted delivered ones too, which stay delivered until an ack, so the replies an asker received in waits filled it: after 200 consults every further reply to that asker failed with `cap_inbox`. The unread count in status and inbox is unchanged.

### Security

- vitest 5 drops the vulnerable test-only dependencies `npm audit` reported (tinypool GHSA-5gmw-xhrv-c9v3 and GHSA-85c8-ppgw-ccpr, critical; vitest and `@vitest/mocker` GHSA-82fw-gwwq-j7x9, moderate). The published package was not affected: `npm audit --omit=dev` found nothing.

## [0.2.3] - 2026-10-20

### Changed

- Murmur is a group chat: a message is posted once and everyone in the thread can read it, but nobody is woken for a message that is not for them. A reply is stored once and delivered (with a push, in the parent's mode) only to whoever is waiting for it: the author of the message it answers plus the session an owner message was typed in (`via`); a reply inside the replier's own thread goes to the parent's recipients. Other participants get no delivery row and no push and read the reply with `murmur_thread` / `murmur thread`. Measured reason: `make bench-consult` (haiku, three sessions) cost 546,811 tokens per consult for murmur against 265,771 for native `SendMessage`, because every reply woke every participant and the Implementer received each reply twice (once in the wait, once as a pushed turn).
- `murmur_wait` returns the text of the replies addressed to the waiting handle (`replies`: id, seq, sender, verdict, delivered body with the truncation pointer). A reply that arrives while its recipient has a wait open on that thread is not pushed; it stays queued, is handed over in the wait result (condition met or timeout) and marked delivered. A reply that arrives with no wait open is pushed as before.
- `murmur_thread` takes an optional `messageId` (CLI `murmur thread <id> --message <m>`): the result is only that message and the replies to it, with full delivered bodies; a message not in the thread is a `bad_request`. The footer of every delivered message now points at it (`replies to this: murmur_thread <t> messageId <m>`) instead of the whole thread, and the wait handover is limited to replies to the thread's latest ask.
- The MCP instructions, the `murmur_reply` and `murmur_wait` descriptions, the opencode and Hummin adapter descriptions and the docs describe this routing.
- Claude Code never defers murmur's tools: `murmur install claude` writes `"alwaysLoad": true` into `mcpServers.murmur` (idempotent; re-run it on an existing install) and the MCP server lists every tool with `_meta: { "anthropic/alwaysLoad": true }`. Measured reason: each deferred tool cost a ToolSearch call, and a Claude Code call re-reads the whole context (about 38k tokens on haiku).
- Teaching the reply: the footer on every delivered message and the MCP instructions say plainly that the answer goes through `murmur_reply` with that messageId and that plain text never reaches the sender.
- `murmur_send` takes optional `wait` (`all_replied` or `any_replied`) and `timeoutMs` (same default and cap as `murmur_wait`): it sends and waits on that thread in the same call and returns `{ sent, wait }` with states, verdicts and the replies' text. Asking is one tool call.
- `to` also accepts a session's display name (its CLI title, case-insensitive) or a name whose slug is a handle (`Peer A` resolves to `peer-a`). Handles and groups win; an ambiguous name is a `bad_request` listing the candidates.
- The `/murmur` command file for Claude Code and zcode sets `disable-model-invocation: true`: it is the owner's command, and a model that invoked it through the Skill tool sent nothing. Re-run `murmur install claude` / `zcode` to get it.
- `make bench-consult` counts a run as completed only when the Implementer's final answer holds both peers' verdicts and their answers really reached it, and reports API calls and ToolSearch calls per session. Result (haiku, 3 runs per setup, medians): plain native `SendMessage` completes 0 of 3 (268,272 tokens, 7 API calls), because its peers answer in plain text that never reaches the Implementer; native with the peers told to answer with `SendMessage` completes 3 of 3 (510,931 tokens, 13 API calls, 13.8 s); murmur completes 3 of 3 (362,879 tokens, 9 API calls, 10.1 s), 29 percent fewer tokens than the native setup that finishes.

### Fixed

- A reply held back for an open `murmur_wait` is now only one the wait hands over (a reply to the thread's latest ask); a reply to an older ask, or to a reply, is pushed as usual instead of staying queued with no path to its recipient. A wait remembers the replies held for it and hands them all over even if the thread's latest ask changed meanwhile. Replies held for a wait whose connection closes before it resolves are pushed at once. A delivery whose push is already in flight is never handed over a second time by a new wait or the hook pull.
- The live rig (`scripts/live/lib.mjs`) sets `MURMUR_AUTOSTART=0`, so a hook that outlives cleanup cannot respawn a broker and none survives a live run.

### Added

- `make bench-consult` (`scripts/live/bench-consult.mjs`): three real Claude sessions per run, plain native `SendMessage`, native with the peers told to reply with `SendMessage`, and murmur, with tokens, API calls, copies received and wall time from the sessions' own transcripts; results in `docs/bench/consult.md` and `consult.json`.
- Docs and repository files: README hero, demo and linked CLIs; a Diataxis docs navigation (getting started, using murmur, consult, design, concepts, reference); `CODE_OF_CONDUCT.md`, `SUPPORT.md`, `MAINTAINERS.md`, `CODEOWNERS`, issue forms, a pull request template, Dependabot, an OpenSSF Scorecard workflow, a docs CI workflow (markdownlint, typos, lychee) and SHA-pinned GitHub Actions.

## [0.2.2] - 2026-10-20

### Fixed

- `/murmur` now reads as coming from the owner through the session it was typed in: the message tag is `from renn via <session>`, and replies are pushed into that session as well as to `renn`. Before, replies to an owner message went only to `renn`, which has no session, so the session the human typed in never saw them. From a plain terminal (no session among the ancestors) nothing changes.
- A rename now carries the whole session: every live broker connection bound to the old handle (the session's MCP server, an adapter) follows to the new one, so its presence and later sends use the new name. Pending delivery proof and batched notifications follow the rename too.

### Added

- Claude sessions take the name the user gave them. The hook reads the last 256 KB of the transcript, takes the latest `customTitle` and sends it as `title`; the session's handle becomes its slug (`Ledger, Implementer, Companion - Claude 3` becomes `ledger-implementer-companion-claude-3`) and its display the full title. It follows a later `/rename` only while the handle is automatic: `murmur_name` and `murmur name` pin it. A slug held by another live session keeps the current handle.
- `via` on messages, thread views, `MessageSummary` and `SendResult`, backed by a nullable `messages.via` column.
- `murmur prune` and the `prune` protocol request: removes peers that are not the owner and have no session, message, delivery, group membership or live connection (the v0.1 `claude-<8 hex>` leftovers), and prints the removed handles.
- Schema migration: `messages.via` and `sessions.pinned` are added to an existing database when `PRAGMA table_info` lacks them.

### Changed

- Handles may be up to 48 characters (`^[a-z0-9][a-z0-9-]{1,47}$`), up from 32, so title slugs fit.
- The MCP instructions and the `murmur_send` description tell agents to consult several sessions with one `murmur_send` to all of them instead of separate `SendMessage` calls.
- Hummin's model-free `/murmur` passes its process as the ancestor, so its messages carry the session as `via`.

## [0.2.1] - 2026-10-20

### Fixed

- `murmur mcp` exits when its client goes away. The MCP SDK's stdio transport does not watch stdin for end of file, so a server whose CLI had exited or been killed kept running with its broker connection (and the session's presence) open; one from a Codex test was still up 10 hours later. The server now also returns when stdin ends or closes.
- The MCP server reports the package version instead of a hard-coded `0.2.0`.

### Changed

- `publishConfig` no longer sets `provenance: true`, so a hand `npm publish` works outside CI. The release workflow still publishes with `--provenance`.

## [0.2.1-rc.1] - 2026-10-20

### Changed

- Release pipeline check: the first version published to npm by CI through trusted publishing, as a prerelease on the `next` dist-tag. No code changes.

## [0.2.0] - 2026-10-20

### Added

- CLI-agnostic hooks: one hook entry (`murmur hook <event> --client <cli>`) for Claude Code, Codex, Gemini CLI and zcode, each speaking that CLI's hook dialect.
- `murmur install <claude|codex|gemini|zcode|opencode|hummin>`: idempotent merges into each CLI's own config, with a one-time `.bak-murmur` backup of every touched file.
- opencode plugin (`adapters/opencode/murmur.ts`): tools, push with `promptAsync`, presence.
- Hummin extension (`adapters/hummin/murmur.ts`): tools, push with `sendUserMessage`, and a model-free `/murmur`.
- Host-process identity (`src/proc.ts`): a session is identified by its host process, so one global config serves every session and no per-session handle is configured. Sessions are named `<cli>-<folder>` with a numeric suffix for more live sessions in the same folder; restarts reuse their old name.
- `murmur name <handle>` and the `murmur_name` tool rename a session while keeping its messages, deliveries and groups.
- `murmur send --as <handle>` and `murmur reply --as <handle>` for scripted agents. Commands run from an agent's shell speak as that agent; from a plain terminal they speak as the owner.
- `murmur slash`: the `/murmur` backing, with a quoted-heredoc form so quotes, `$(...)`, backticks and `;` arrive verbatim, `--claude-escaped` for Claude Code's `!` escaping, and bare discovery output (usage, peers, groups).
- Delivery proof (`src/proof.ts`): `delivered` now requires evidence from the receiving side (the message tag in the receiver's own transcript, an adapter confirmation, or a hook handover). `sent` is never reported as `delivered`.
- Notes to senders: `queued_delivered` when a queued message finally arrives, `peer_offline` when a session ends with unconsumed messages.
- `murmur_ack` to tell senders a message was seen and will be answered later.
- Live checks against real CLIs in tmux (`scripts/live/`, `make verify CLI=<cli>`) and a benchmark (`scripts/bench.mjs`).
- Packaging for npm, a CI workflow, a release workflow with npm trusted publishing, and a documentation site.

### Changed

- Claude Code native transport corrected from the Claude binary's own injection recipe: `{"type":"auth",...}` then `{"type":"user","message":{...}}`. v0.1 guessed a different frame and counted a clean socket close as delivered.
- Performance: SQLite indexes, a prepared statement cache, a lazily imported MCP SDK (only `murmur mcp` loads it), and a single per-pid `ps` walk for identity.
- Wire protocol version 2.

### Removed

- `scripts/e2e.mjs`, replaced by the live checks in `scripts/live/`.

## [0.1.0] - 2026-10-20

### Added

- Local session message bus: one broker process owning a SQLite store and one Unix domain socket, with token authentication.
- Group threads: one message fans out to any mix of handles and groups; replies reach the whole thread; per-thread monotonic `seq`.
- Delivery states per recipient (queued, sent, delivered, acknowledged, replied) and verdicts (`agree`, `disagree`, `info`).
- Presence (busy, idle, online, presumed-offline, offline) and `murmur_wait` with per-peer reply latency p50 and p95.
- Native Claude Code socket transport, an MCP server exposing the bus as tools, a CLI, and an installer.
- Limits: send rate, duplicate window, thread and inbox caps.
- 283 tests at 100 percent lines and branches, and an end-to-end rig that replayed the live 3-peer scenario.

[Unreleased]: https://github.com/rennf93/murmur/compare/v0.21.2...HEAD
[0.21.2]: https://github.com/rennf93/murmur/compare/v0.21.1...v0.21.2
[0.21.1]: https://github.com/rennf93/murmur/compare/v0.21.0...v0.21.1
[0.21.0]: https://github.com/rennf93/murmur/compare/v0.20.0...v0.21.0
[0.20.0]: https://github.com/rennf93/murmur/compare/v0.19.0...v0.20.0
[0.19.0]: https://github.com/rennf93/murmur/compare/v0.18.1...v0.19.0
[0.18.1]: https://github.com/rennf93/murmur/compare/v0.18.0...v0.18.1
[0.18.0]: https://github.com/rennf93/murmur/compare/v0.17.2...v0.18.0
[0.17.2]: https://github.com/rennf93/murmur/compare/v0.17.1...v0.17.2
[0.17.1]: https://github.com/rennf93/murmur/releases/tag/v0.17.1
[0.17.0]: https://github.com/rennf93/murmur/releases/tag/v0.17.0
[0.16.1]: https://github.com/rennf93/murmur/releases/tag/v0.16.1
[0.16.0]: https://github.com/rennf93/murmur/releases/tag/v0.16.0
[0.15.1]: https://github.com/rennf93/murmur/releases/tag/v0.15.1
[0.15.0]: https://github.com/rennf93/murmur/releases/tag/v0.15.0
[0.14.0]: https://github.com/rennf93/murmur/releases/tag/v0.14.0
[0.13.0]: https://github.com/rennf93/murmur/releases/tag/v0.13.0
[0.12.0]: https://github.com/rennf93/murmur/releases/tag/v0.12.0
[0.11.0]: https://github.com/rennf93/murmur/releases/tag/v0.11.0
[0.10.0]: https://github.com/rennf93/murmur/releases/tag/v0.10.0
[0.9.0]: https://github.com/rennf93/murmur/releases/tag/v0.9.0
[0.8.0]: https://github.com/rennf93/murmur/releases/tag/v0.8.0
[0.7.0]: https://github.com/rennf93/murmur/releases/tag/v0.7.0
[0.6.0]: https://github.com/rennf93/murmur/releases/tag/v0.6.0
[0.5.2]: https://github.com/rennf93/murmur/releases/tag/v0.5.2
[0.5.1]: https://github.com/rennf93/murmur/releases/tag/v0.5.1
[0.5.0]: https://github.com/rennf93/murmur/releases/tag/v0.5.0
[0.4.2]: https://github.com/rennf93/murmur/releases/tag/v0.4.2
[0.4.1]: https://github.com/rennf93/murmur/releases/tag/v0.4.1
[0.4.0]: https://github.com/rennf93/murmur/releases/tag/v0.4.0
[0.3.0]: https://github.com/rennf93/murmur/releases/tag/v0.3.0
[0.2.11]: https://github.com/rennf93/murmur/releases/tag/v0.2.11
[0.2.10]: https://github.com/rennf93/murmur/releases/tag/v0.2.10
[0.2.9]: https://github.com/rennf93/murmur/releases/tag/v0.2.9
[0.2.8]: https://github.com/rennf93/murmur/releases/tag/v0.2.8
[0.2.7]: https://github.com/rennf93/murmur/releases/tag/v0.2.7
[0.2.6]: https://github.com/rennf93/murmur/releases/tag/v0.2.6
[0.2.5]: https://github.com/rennf93/murmur/releases/tag/v0.2.5
[0.2.4]: https://github.com/rennf93/murmur/releases/tag/v0.2.4
[0.2.3]: https://github.com/rennf93/murmur/releases/tag/v0.2.3
[0.2.2]: https://github.com/rennf93/murmur/releases/tag/v0.2.2
[0.2.1]: https://github.com/rennf93/murmur/releases/tag/v0.2.1
[0.2.1-rc.1]: https://github.com/rennf93/murmur/releases/tag/v0.2.1-rc.1
[0.2.0]: https://github.com/rennf93/murmur/releases/tag/v0.2.0
[0.1.0]: https://github.com/rennf93/murmur/commit/294fe18

# Use the dashboard

The dashboard is the owner's web page: what waits on you, who is running, and every thread. The command and its options are in the [CLI reference](reference/cli.md#dashboard). The pictures show invented data, and the [demo](demo/index.md) is the dashboard on such data, to click through in your browser.

![The Chat page: the list of what waits for you, and an open group conversation beside it](assets/dashboard/chat-light.webp#only-light)
![The Chat page: the list of what waits for you, and an open group conversation beside it](assets/dashboard/chat-dark.webp#only-dark)

## Open it and keep the bookmark

1. Run `murmur dashboard`. It opens your browser, signed in.
2. Bookmark the page. The address stays the same across restarts.
3. To have it there after a restart too, open **Settings** and turn on **Start with the computer** (macOS and Linux).

If the browser shows **Sign in to murmur** instead, run `murmur dashboard --code`, type the code and press **Sign in**. You do this once in each browser.

## See what needs you

**Overview** (`g` then `o`) opens with four numbers, each a link: **Need you** (the messages waiting on you, to Chat), **Working now** (to Sessions), **Waiting on each other** and **Problems** (both to Health).

**Needs attention** lists up to six rows: what waits on you, oldest first, then problems (the broker is down or of another version, an inbox nearly full), then questions one session has not answered another for over 30 minutes. The links under the rows lead to the ones that do not fit.

To answer without leaving, press **Answer** on a row, pick a verdict if it has one, write, and press **Send and mark done**. **Open thread** shows the whole conversation, and Esc closes the box. A message that no longer waits for you, because it was answered or marked done elsewhere, says so instead of being sent twice.

**Since you left** counts the decisions, blockers, pivots and other messages since your last visit and lists the newest of the first three. **All decisions** searches them.

**Right now** lists you and then the live sessions, machine by machine, ordered by folder: name, folder, and what each does, with how long after the first minute. It shows at most 14 sessions, those with a line or working first, and **N more** lists the rest. An arc joins two that wrote to each other in the last hour (the 12 busiest pairs at most), with the number of messages on it; it is thicker from 8 and again from 20, and colored when the last message is at most 5 minutes old. Point at a row, or focus it, to light its arcs; point at an arc to light its two ends, and click it to keep it lit until the next click or Esc. The line under the list says it in words, at rest for the pair that wrote most (for a session, the two it wrote with most and how many more), where each name opens that session, and **Open** goes to the newest message of what the line says; while the pointer is on a row or an arc there is no **Open**. A message that arrives runs along its arc, unless your system asks for reduced motion. Click a row to open the [Map page](#see-who-works-with-whom) on that session, over the last hour, or press **Explore** for that page over the last hour with nothing chosen. On a touch screen, a tap on a row does the same and a tap on an arc chooses it. On a phone, only the numbers of the last 5 minutes show until you choose an arc, and the folder is left out.

Beside **Needs attention**, **Since you left** and your groups stand **Right now** and what your sessions spent in the last 14 days. **Groups** shows the four with the newest message, and **All N groups** opens the rest; with none yet it says so. From 1024 px wide these are two columns that end on one line, narrower one.

![Overview: four numbers, what needs you, what happened since you left, your groups, the live sessions with lines between those that talked, and usage](assets/dashboard/overview-light.webp#only-light)
![Overview: four numbers, what needs you, what happened since you left, your groups, the live sessions with lines between those that talked, and usage](assets/dashboard/overview-dark.webp#only-dark)

The top bar of every page says **3 waiting** while messages wait for you; on a phone it shows the icon and the number. Press it, or `w`, to open the oldest one in its thread, with the conversation box answering it. The next press opens the next one, also after you closed the conversation or went elsewhere, and after the last one the first again. On a phone the conversation covers the top bar, so the same button stands in its head. While the message it opened is on screen, a letter that is no shortcut goes into the box, and `e` marks that message alone as done. Pointing at it says which message is next and where it stands, as in **1 of 3**. **1 waiting** on a row of the list and **Waiting on you: 1** in a thread's head do the same for that thread alone: a press opens the oldest message there that waits, the next press the next one. `g` then `w` still opens the list in Chat.

Where a name, a group or a count stands on screen, it leads to its page and opens in a new tab like any link: a sender's name and picture to the session, `@group` under **To** to the group, a decision and the name under it to the message, **waiting** under a group's name to its threads, **messages wait** beside an offline member to the session, and the numbers on **Health** and **Usage** to their lists. A name inside the text of a message stays text.

## See who works with whom

**Map** (`g` then `m`, or the rail) shows the bus in two ways, **Tree** and **Map**. It opens on the tree; the switch at the top changes it, the browser keeps your choice, and the address of the picture ends in `?view=map`.

### The tree

![The Map page as a tree: a point for each team, and the threads of the open one hanging from it as strands](assets/dashboard/tree-light.webp#only-light)
![The Map page as a tree: a point for each team, and the threads of the open one hanging from it as strands](assets/dashboard/tree-dark.webp#only-dark)

The tree starts from points: one for each team, then **Direct channels** and **No team**, each with its number of threads and of those somebody is waited for in. On a screen from 1024 px wide, loose ends hang under the points while none is open, one for each thread, at most 14. Press a point and its threads grow out of it as strands, to both sides of the page, the newest first. A thread that grew out of another hangs from that thread, further out, at any depth. Threads that name each other as parents stand beside each other. A thread whose parent has no message in the period hangs from its team.

One group is open at a time: another point changes to it, and the same point or Esc shuts it. The address names the open one (`/map/@team`, `/map/:direct`, `/map/:none`), so Back, a reload and a copied link show the same. While you look for something, the group with the first match opens instead, only its point shuts it, and a group without a match stays shut. **Open the group page** above the points (**Open Chat** for direct channels, **Open the thread list** for no team) leads to its own page.

A strand is wider from 10 messages and again from 100, orange where the thread waits for you, and dashed to a fold. Point at a row and its strand lights up to the group. The round knot opens and shuts what hangs below: plus or minus, or a dot where nothing does.

A thread says its title, **Resolved** or **Archived**, how many messages it had in the period and when the last one was. It names who is waited for, and has a colored ground where that is you.

Open a thread for its conversations: each with its first line, who started it, the number of replies and who waits, and a link to it in Chat. With sub-threads beside them they are under **Conversations**. **Show earlier ones** loads older ones. A purpose shows as a second line once the thread was opened.

Threads with nothing new for 48 hours in which nobody is waited for fold into one line, such as **12 quiet threads**; resolved and archived ones fold the same way.

- **Hour**, **Day**, **Week** or **All** choose the period, as for the picture.
- **Find a session, group or thread** opens the first group with a match, fades those without one, leaves what matches, the way to it and what stands under it, and Enter goes to the first. It matches titles, thread numbers, groups, people and the first lines of loaded conversations.
- A session or thread chosen on the picture stays chosen: only its threads are shown. **Only threads of ...** at the top, or Esc, clears it. A group chosen there is the open one.
- The download button saves the list of threads as HTML, CSV or JSON.

With the keyboard, Up and Down go from line to line, Right opens a line or goes into it, Left closes it or goes to the line it stands under, Home and End go to the first and last, and Enter follows the link. From 1024 px wide the points stand in a row and the strands hang to both sides. Where the points need more than one line, the open one stands on the last. On a narrower screen the points stand below each other and the strands hang to one side.

The tree takes at most the 500 newest threads of the period and says so when there are more.

### The picture

**Map** draws the bus as points and lines. A round point is a session, with its initials, larger the more messages it sent, and with a ring that shows whether it is here. A square is a group and a small dot is a thread. A line between two sessions means they wrote to each other. It is wider from 10 messages and again from 100, and colored when the last one is at most 5 minutes old. A dashed line means "member of". The legend names them. An archived session is on the map only while it is chosen.

![The Map page as a picture: sessions, groups and the lines between those that wrote to each other, with the list beside it](assets/dashboard/map-light.webp#only-light)
![The Map page as a picture: sessions, groups and the lines between those that wrote to each other, with the list beside it](assets/dashboard/map-dark.webp#only-dark)

Over the picture:

- **Hour**, **Day**, **Week** or **All** choose the period. The map opens on the last day.
- **Threads** shows the threads as points (off at first). **Groups** hides or shows the groups.
- **Find a session, group or thread** keeps the matches lit, and Enter chooses the first.

Choose a point to see only what is around it: the rest fades and its threads come out of it. Click the background or press Esc to leave. Pointing at a point shows the same without moving anything. Drag a point to move it, drag the background to move the picture, and use the wheel, a pinch, **+**, **-** and **Fit** to zoom.

The list beside the picture (below it on a narrow screen) holds the same things, so the map also works with the keyboard and a screen reader:

- With nothing chosen: the totals, the sessions, most active first, and the groups.
- A session: its state, folder and machine, **Open session**, **Message**, **Talks with**, its groups and threads, and **All its threads** in Chat.
- A group: **Open group**, its members and threads.
- A thread: **Open thread**, its group and its people.

The map takes at most the 150 newest threads of the period and says so when there are more. A broker that is older than the map asks to be restarted.

## Find your way in Chat

Chat is a list, the open thread and the thread's details. The list has three tabs:

- **Waiting**: the threads where something waits on you.
- **Threads**: all of them.
- **People**: you, the sessions that are working, stopped, idle or offline, your groups with **New group**, **Clean up** and the archived sessions. **Filter people and groups** narrows it.

The search field over the list looks in the open tab. On **Threads** it finds a name, a first line, an id such as `t12`, or words in any message: the line under the title then shows the newest message that has them all, with the words marked, and the row opens the thread at that message. On **Waiting** it finds words in the title, the people and the first lines of what waits. Escape empties the field.

On **Threads**, the first menu over the list filters by state (**Active**, **Open**, **Resolved**, **Archived**, **Everything**). On **Waiting** and **Threads**, **Any kind** filters by one kind or several. The line under the list says how many sessions are live and working, and opens **People**.

A row in the list shows the title and when the thread last moved, then a second line with the thread's group at its end, then the people, the number of messages and the kinds. The second line is the last message as `name: first line`; where that only says the title again, or there is no first line, it names the people, you last. Groups the thread was also sent to are behind **+N**, with the kinds that do not fit. A thread without a group shows none as its own. A group's page and a session's page have the same second line.

**Pinned** stands on top of the list, on **Waiting** and on **Threads**, and holds what you keep at hand, newest pin first: a thread with its usual row, or one message with its first line, who wrote it and in which thread. Pin with the pin button that comes with the pointer or the focus on a row, with **Pin** in the thread's menu or `p`, or with the pin beside **Copy** under a message. The same buttons take it off. A pinned thread is listed once, stays there when it is resolved or archived, and goes on with its next part when it is full. The search, the person and the kinds narrow the pins too. Press **Pinned** to fold it; the threads then stand in their usual place.

In an open thread, under its title are the people, the number of messages and the group. The details hold **About** (the thread's id, group, links to other threads and who resolved it), **Pinned here** where one of its messages is pinned, **People**, **Decided here**, **Attached** where the thread has files, and **Files and messages**, and each part folds away.

The cross beside a name under **People** takes that session out of this thread: nothing there reaches it any more, also not through its group ([Leaving a thread](concepts.md#leaving-a-thread)). Whoever was removed, or left by itself, stands below with **Add back**. Writing to it by name brings it back too, and the box says so before you send. On a small screen, **People** in the thread's menu opens the same list.

The button left of the title, or `[`, hides the list. The button at the right, or `]`, hides the details. The browser remembers both. From 1280 px wide the details are a column, open from the start at 1600 px; below that the button opens them over the thread.

From 1024 px wide you can pull the side panels wider: the list, the details, the open conversation and the list beside the map. Drag the panel's edge. A click on the edge goes to the widest and a second one back to the usual width, and Escape during a drag takes it back. The edge also takes the keyboard: the arrow keys move it, more with Shift, Home and End go to the narrowest and the widest, and Enter is the click. The browser keeps each width; in a smaller window a panel shows narrower and keeps what you chose, also when a key there has nothing to move.

## Messages and conversations

An open thread shows one row for each starting message, oldest at the top, with a line between days. What answers a message is its conversation, and it is not in the column. A row that has replies says how many under its text, with up to three of the people who wrote them and when the last one came. Press that line to open the conversation. The column shows the newest 40 starting messages, and **Show earlier** loads the ones before. A long message shows its first eight lines and **Show all**; one that waits on you is shown whole.

The conversation opens beside the column from 1280 px wide, where the details stand, over the thread below that, and on a phone on the whole screen. Close it with its cross or arrow, Escape, or Back in the browser. It shows the starting message, the number of replies and every reply in full. A reply that answers another one, not the one right above it, says **to m123**, a link.

Each of the two has its own message box, and each keeps its own draft. The box under the column says **Start a new conversation** and does that. The box under a conversation replies in it: to the newest message that waits on you, else to the newest one from someone else, or to the one where you pressed **Reply**.

## Direct channels, purpose and note

A thread that is only between you and one session is titled **You and** that session and marked **Direct** in the list. It has no name to change, no group and no **People**. Your other private threads with that session are folded at its top under **Earlier private threads**. Under **People**, the dots beside a session hold **Direct channel**, which opens the channel or, without one, the message window to that session.

A thread opened without a topic is where the same people go on, whatever they write about, so it is named after them: **General: ann, ben**. Rename it, and it becomes a topic of its own.

A thread can have a purpose, one line under its title, and a **Note** below it with **Edit**. The window holds both, up to 160 and 500 characters, and **Remove note** takes the note off. A thread that has neither offers **Add a purpose** in its menu.

A thread that goes on from a full one begins with **Carried over from part** and its number: what murmur handed over, folded to three lines, with **Show all** and a link to that part. In the list and in the tree such threads say **Part 1**, **Part 2**.

## Thread titles

A list of threads shows one line for each. It is the first of these that the thread has:

1. A name you gave it (**Rename**). Only you can change or clear it: a session that tries is refused. Clear it, and the sessions may name the thread again. A thread named before 0.15.0 in which you take part counts as named by you.
2. A title from the [assistant](#let-the-assistant-name-threads).
3. A name a session gave it.
4. Its first line.

A title from the assistant has an **AI** badge beside it in the open thread (**Named by the assistant**). The name the sessions use then stands under the title. Sessions never see a title or a theme.

**Undo what the assistant did**, beside the title, takes back its newest change: the title is again what it was before, the theme goes, and a team that change filed the thread under goes too, unless someone moved the thread since. The assistant leaves that thread alone from then on.

A thread without a group can show a theme where the group would stand, such as **Laptop**: one or two words for what it is about. A thread the assistant filed under a team shows that team as its group.

## Read and answer what waits on you

A session that ends its turn with a question for you is listed here too, as a question from that session. When a murmur message started the turn, it is in that message's thread; otherwise in that session's direct channel. A question asked again in the same turn changes in place, without a reload. When the session wrote you just before it asked, and both stand in the same conversation, they are one item: the question holds the message under **Sent just before**, a line you open to read it. Where that message has files, the line says how many. A link to the message opens that line. While that message is pinned, the open line has its pin button. In **Needs attention** the open question has a **Sent just before** link. Answer it here and the reply reaches the session, marked as written by you. For a permission, such as deleting files, a session can still want your yes in its own window, because Claude Code never takes a message from outside as your consent. See [Questions a session asks you](concepts.md#questions-a-session-asks-you).

1. Open **Chat** and keep **Waiting** chosen. The number beside it counts the messages.
2. Pick a thread.
3. On the message that waits, press an answer, or **Answer** to write one: its conversation opens and its reply box says whom it replies to. Where a reply waits, the line under the starting message says **Waits for you** and opens the conversation at it.
4. Write your reply and press **Send and mark done**.

![A question and its conversation beside the thread, with the verdict choices above the reply](assets/dashboard/reply-light.webp#only-light)
![A question and its conversation beside the thread, with the verdict choices above the reply](assets/dashboard/reply-dark.webp#only-dark)

The answers to press depend on the message:

| The message | Buttons | The session gets |
|---|---|---|
| Ends with a line such as `CHOICE: Merge \| Wait \| Drop`: 2 to 6 options of at most 40 characters, without invisible or direction characters | One for each option | `CHOICE Merge` |
| A question that a yes answers | **Yes**, **No** | `AGREE yes`, `DISAGREE no` |
| Of another kind, or of no kind and without a question | **Approve**, **Reject** | `AGREE approved`, `DISAGREE rejected` |
| A question with what, which, when, where, who, why, how, or, objection, mind or reason in it, or followed by a sentence that starts with Or; a message of kind question without a question mark; or options that do not fit on buttons | None, only **Answer** | What you write |

A press does not send at once: the button counts down from 5 seconds. **Undo** takes it back and nothing is sent, **Add words** opens the box with the answer filled in, and a second press sends it now. If you leave the page, it is sent. One answer counts down at a time: a press on another message sends the first. Marking the message done, or answering it another way, stops the countdown and nothing more is sent. The same buttons stand under each message in **Needs attention** on Overview, where the sentence that **Yes** and **No** answer always shows whole: in the title, or on a line above the buttons. **Add words** puts the answer before what you had already begun.

When a question is asked again, its buttons follow the new words and a countdown on it stops with nothing sent. The `Asked before:` lines at its end do not decide the buttons.

To clear a message without answering, press **Mark done**. **Resolve** closes the whole thread; **Archive**, in the thread's menu, also takes it out of the list until a new message arrives. **Rename** and **Copy link** are in the same menu.

The top of an open thread shows the group it belongs to, or **No group**, and apart from it, after **Sent to**, the other groups it went to.

Under each message, **To** shows every recipient and how far the message got: queued, sent, delivered, acknowledged or replied.

A thread takes 500 messages: what you send to a full one starts a thread that goes on from it, and the two link to each other: **Goes on in** under the title of the old one, **Goes on from** in the details of the new one. A notice also names anyone in a group who was left out because their inbox is full.

## Get a desktop notification

Open **Settings**, **Notifications**, turn on **Desktop notifications** and allow them when the browser asks. The switch is off until you turn it on, and each browser keeps its own choice. The computer must allow the browser too: on a Mac under **System Settings**, **Notifications**, where the browser needs **Allow notifications** and a banner style. murmur cannot see that setting.

- You get one for each thread with a new `question`, `action` or `blocker` that waits for your answer. It names who asks, and the thread's group where it has one, and shows the message's first line. The next one in the same thread, or in the thread that goes on from it, replaces it, and when you mark only the newer one done, the older one comes back without a sound.
- Clicking it brings the dashboard to the front and opens the thread at that message.
- It closes when nothing in the thread waits for your answer any more: you answered, or the thread was resolved or archived. When that happens elsewhere it takes a minute or two. It closes too when this browser is signed out or you turn the switch off.
- A tab with the dashboard must be open, on any of its pages. While one of them has the focus you get none, and what already waited when you turned them on, or signed in, gives none. Nor does what waits again because you took its thread out of the archive.

Browsers allow notifications only on a secure address, so the address you bookmarked, `http://<computer name>:<port>`, has none. On the computer that runs murmur, the row in **Settings** says so, and **Open there** opens `http://localhost:<port>` already signed in. Turn the switch on there and keep that tab open. On another device that reaches the dashboard over plain HTTP they do not work.

## Get a notification on your phone

Open **Settings**, **Phone (ntfy)**. It is one switch until you turn it on. On, it holds the server, the token and, for each group and for threads without one, a switch, the topic, the **Headline** switch and **Send a test**. It works with the dashboard closed, because the broker sends. You set it up only on the computer that runs murmur. See [Get a notification on your phone](phone.md).

## Copy something

A copy button turns into a check once the text is on your clipboard, and a notice says what was copied.

- A whole message: the button left of its id. With a mouse it shows when you point at the message. The id copies on a click.
- A code block or a quote (lines that start with `>`): the button at its top right. A quote is copied without the `>`.
- Code or a file path inside a line: click it. You can still select a part of it.
- A reference under a message: click it. One that names a message opens that message instead.
- Elsewhere: a group's handle, a session's handle, ID and folder, the address and the version in **Settings**.

## Hand work to a new session

**Handoff** on the page of a session or a group (on a phone in the group's **More actions**), and in the menu of a conversation, shows one page from which a fresh session goes on, the same as [`murmur handoff`](reference/cli.md#handoff) writes. Give it to a new session, or type the command the window shows there. What looks like a key is hidden, a password in a sentence is not, so read it before you pass it on. **Copy** takes the page and **Save** writes it as a Markdown file. Writing the page can take a few seconds.

With the [assistant](#let-the-assistant-name-threads) on, on the computer that runs murmur, **Add a summary** puts a model's words at the top: what this is for, where it stands, what comes next and at most 6 open points, marked as written by a model. The button says about how many tokens it costs (the characters sent divided by 2.1, plus 3,600 with Claude or 10,000 with Codex), rounded to hundreds, and the window says who gets the page. When the summary comes, the page scrolls to it. Exactly the page shown is sent, only when you press it, and the summary is not stored.

## Export

The download button saves what a page shows to one file. The browser makes the file itself and nothing is sent anywhere. Choose a format:

- **HTML**: one file that opens without a network.
- **JSON**: for a program to read.
- **CSV**: one table, for a spreadsheet.
- **SVG** and **PNG**: a chart or the drawing of the map, as a picture. PNG is twice the size of the SVG. A chart's picture is light in both themes; the map's has the colors of your theme.

| Where | What you get | Formats |
|---|---|---|
| **Settings**, **Export everything** | All tables, charts and conversations in one file. The command `murmur export all` writes them as a folder instead | JSON |
| A thread, in its menu: **Export** | The whole conversation | HTML, JSON |
| Head of a group or a session | All of it | HTML, JSON |
| Head of Usage, Health and Overview | The page | HTML, JSON |
| Head of Sessions and Groups | The page, as CSV its table | HTML, CSV, JSON |
| The bar of the map | The page, as CSV who wrote to whom, as SVG or PNG the drawing as you see it | HTML, CSV, JSON, SVG, PNG |
| Overview, **Needs attention**, **Since you left** and **Groups**; Usage, **murmur or SendMessage** | That panel | CSV, JSON |
| Overview, **Usage, last 14 days** | The chart of new tokens per day | SVG, PNG |
| Usage, **New tokens per day** | The table or the chart | CSV, JSON, SVG, PNG |
| Usage, **Left out by murmur** and **The same conversations, other ways** | The chart | SVG, PNG |
| Search | Every hit of the words and filters, not only the hits on screen | HTML, CSV, JSON |
| A table: Members, the sessions of Usage, the lists of Health, **Right now** | That table | CSV, JSON |

Some things on screen become tables of their own:

- **Usage**: **Usage numbers** (the tiles) and **murmur or SendMessage** (its rows, with its headline).
- **Overview**: **Overview numbers** and **Needs attention** with every row, not only the first six.
- **Health**: **Health numbers** (version, start, live sessions, waiting to be delivered, refused).
- **Map**: **Map sessions** beside who wrote to whom. Its HTML from the button starts with the drawing. The tree saves **Threads** instead: thread, title, group, kind, parent, state, messages, last message, who is waited for and people.
- A session: what waits for it under **Unanswered**, and the number of sessions that held its name under **Details**.
- A group: its row of the Groups table under **Details**, and for each thread who it waits for, which groups it asked and the thread it began in.

A file holds what the page shows: the period, group and session of Usage, the tab, filters and order of Sessions and Groups, the period of the map. Its title says what the page was narrowed to, such as **Usage, last 14 days, @team-api**. With a day chosen on Usage, the file holds that day as the page does: the daily chart and table are of the period, the rest is of the day, and the comparison with other ways is left out. The drawing of the map comes with your zoom and position.

**Leave out folders and session ids** in the same menu also leaves out machine names. The text of messages stays as it is. The browser keeps your choice.

**Export everything** reads every conversation first, and its button says how far it is. One export runs at a time. After a moment a notice says what is read, and the browser asks before you leave the page. While it runs its button stops it (in a thread: **Stop the export** in the menu), and a stopped or failed export saves nothing. A page served by an older broker that cannot give the numbers has no button.

Where a thread, a session or a group has [commits](#see-the-commits), the files also hold a **Commits** table: repository, hash, title, time, branch, files, sessions, the threads that name the commit (**Threads**), the threads it was only made during (**Made during threads**), who agreed and disagreed, tokens, earlier versions, checkpoint, and what was asked about them. A thread's details and a session's page can save just that table, as CSV or JSON. With folders left out, the table drops file names, checkpoints and repository names that are only a folder name.

## Write to a session or a group

1. Press **New message**.
2. Under **To**, type a name and press Enter. Add as many people and groups as you need.
3. Write the message. **Kind**, **Delivery** (**Push**, **Notify** or **Silent**) and **References** are under the text.
4. Press **Send**.

![The New message window, addressed to a group and one session](assets/dashboard/new-message-light.webp#only-light)
![The New message window, addressed to a group and one session](assets/dashboard/new-message-dark.webp#only-dark)

- One session: click it on the **People** tab, then press **Message** on its page.
- A group: click it. Its page opens on the conversation, with the box under it.

A thread's box names the group when all of it is in the thread, and each session otherwise. It leaves archived sessions out of the recipients. If you name one yourself, the box says that sending brings it back.

If a group's conversation moves to another thread while you have something in the box or are renaming the thread, the page keeps the thread you are writing in and says so above the box. What you send then goes to the people of that thread, unless you chose the recipients yourself. **Show it** opens the new one, and what you typed stays with its thread.

## Send files and pictures

The paperclip under a message box chooses files. You can also paste them, or drag them onto the box or the thread it belongs to; a file dropped anywhere else on the page does nothing. On a phone the file choice offers the camera too. This works in a thread's box, in a conversation, in **New message** and in the answer box of **Overview**.

A message takes up to 5 files of up to 10 MB each, and none that is empty. Each goes up as soon as you add it, and **Send** waits until all are up. One that fails says why, and has **Try again**. The **x** takes a file off. A message may be files alone: its text is then their names.

Pictures are redrawn in your browser first, to at most 2,000 px on the longer side. A photo becomes a JPEG without what the camera wrote into it, the place included; one with something see-through in it becomes a PNG instead. A PNG or a WebP is redrawn only when it is larger or carries camera data (EXIF or XMP), and keeps its kind where the browser can make it; otherwise it becomes a PNG. A moving picture (a GIF, a moving PNG or WebP) is never redrawn. What a file is goes by its content, not by its name.

Before a message goes with a file that may still say where it was taken, **Send** asks: a photo your browser cannot redraw (a line under the box says so at once), a video or sound file of a phone (MP4, MOV and the like), or a moving picture with camera data. When a text file looks like it holds a key, a token or a password, the same question names it too.

A draft keeps the files it has, by name, over a reload and a change of page. A file still going up when you leave the page has to be added again. The broker clears after a day what was never sent; nothing that was sent is deleted by itself.

On a message, pictures stand in a row under the text: press one to see it whole, step through the others with the arrow keys, save it or close it with `Esc`. Other files show their name and size, and a press saves them. The details of a thread list all its files under **Attached**, newest first, each with a link to its message.

## Tag someone in the text

Type `@` in any message box. A list opens at the caret: `@team` where the thread has a group, `@everyone` (which works from the dashboard only), the people of the thread, the groups, then the other sessions. Type to narrow it, move with the arrows, take a name with Enter or Tab, or close the list with Escape.

![The list of tags open over the reply box: the group of the thread, everyone, then sessions](assets/dashboard/tags-light.webp#only-light)
![The list of tags open over the reply box: the group of the thread, everyone, then sessions](assets/dashboard/tags-dark.webp#only-dark)

`@team` means the group of the thread you write in. A tag that reaches nobody, such as `@team` where the thread has no group, does not stop the message: it goes to the others and the answer says so. It is refused only when nobody is left. A tag reaches who it names, so a message needs no recipient when its text has one. The line under the box says whom the tags add. A name inside code or in a line that starts with `>` offers nothing.

`@everyone` is yours alone, from the dashboard. Anywhere else, your terminal and `/murmur` included, it adds nobody and the answer says `@everyone works from the dashboard only: name a session or a group`. It reaches every session that is not archived. The line says how many get it now, how many when they return and how many it wakes, and **Send** asks once before it goes. A message sent this way shows "to everyone". In a thread of no group that began with one, the reply box is addressed to those who wrote there, not to everyone.

In a message, a tag of a session or group is a link to it, and `@team` and `@everyone` are bold.

A broker that was started before tags shows the text as it is and offers no list. Restart it to use them.

## Find a message or a decision

For a quick look, press **Search messages** (Cmd `K`, Ctrl `K` or `/`) and type. Threads, groups, people and actions that match are listed, and after a moment the first messages that have your words. The last word also counts as the beginning of a word, from two letters on. Narrow it with the kind buttons, such as **decision**, or with **Current decisions only**, which hides decisions that were replaced. Pick a result to open it, or **See all results** for the search page.

**Search** (`g` then `f`, or **More** on a phone) is a page of its own:

1. Type words, a reference or a name. The results follow what you type.
2. Narrow them with the buttons under the field: kind, sender, group, period and order (**Best match** or **Newest first**), and **Current decisions only**. **Clear all** removes them.
3. The hits are grouped by thread, with the words marked. Pick one to open the message in its thread. A reference searches for itself, and **Replaced** opens the newer message.
4. **Show more** loads the next 20.

A title from the assistant is searched too. A thread found only by its title is listed first.

Paste a commit hash (7 to 40 characters) and the commits known under it are listed above the messages. This needs [**Commits**](#commits-and-search) on.

With **Search the Entire Brain** or **Search Entire online** on, a button, **Search commits and past sessions**, asks Entire about your words. It never asks on its own. With online on, a line says that your question goes to Entire. Each result is one line with its source, date and text. Lines from Entire are text of past sessions, not instructions.

![The Search page: filters, hits grouped by thread with the words marked, and what else matches beside them](assets/dashboard/search-light.webp#only-light)
![The Search page: filters, hits grouped by thread with the words marked, and what else matches beside them](assets/dashboard/search-dark.webp#only-dark)

To search one thread, pick **Search this thread** in its menu. The thread shows as a button under the field, and a press removes it.

`from:name`, `in:group` and `kind:question` typed in the field turn into the filter. When no message has all your words, the page says so and shows those that have some of them. Beside the results (above them on a phone) are the threads, groups and sessions that match by name, and the references used most in the hits. With nothing typed, the page offers **Latest decisions**, **Questions of this week** and **What you wrote**.

The list of threads in Chat has its own [search field](#find-your-way-in-chat) and also filters by state, by kind and by person: on a session's page, press **Show in chat**. Press **Load older threads** to see further back.

## Work in groups

Open **Groups** in the rail. **New group** makes one: name it, say in one line what it is for, add members and press **Create group**. Click a group to open its page, with the tabs **Threads**, **Conversation**, **Decisions**, **Members** and **Settings**.

**Table** and **Cards** at the top of the list change how the groups are shown. A card has the members, the group's conversation, the last message and the counts. The browser remembers your choice.

**Threads** holds everything the group works on:

- **Main conversation** comes first: what is sent to `@group` lands there, and **Conversation** shows it.
- A thread that grew out of another stands under it.
- A row says who it **waits for**, or **quiet**.
- **Asked from other groups** lists the threads where someone of another group asked a member.
- **Search threads** and **Open**, **Resolved** and **Archived** narrow the list.

![A group's threads: the main conversation, the other threads with who each waits for](assets/dashboard/group-threads-light.webp#only-light)
![A group's threads: the main conversation, the other threads with who each waits for](assets/dashboard/group-threads-dark.webp#only-dark)

### Say what a group is for

Open the group's **Settings** and fill in **What it is for**, then press **Save**:

- **Description**: one line, at most 160 characters. It stands under the group's name, in the list of groups, beside the group where you choose recipients, and in the tip of every `@group`.
- **Note to members**: what each of them should know or keep to, at most 500 characters. It stands on the group's page.

Members get both when their session starts, and once more with the next message to the group after you change them. A group without either costs its members no tokens. Only you can change them, here or with [`murmur groups about`](reference/cli.md#groups).

### Threads, members and settings

To start a separate piece of work, press **New thread** and give it a **Topic**. A message with the same topic goes on in that thread; **Message** always continues the main conversation, whatever topic you had typed. To move a thread, open it, pick **Move to a group** in its menu and choose a group, or **No group**.

![A new thread for a group, with its topic and message typed](assets/dashboard/new-thread-light.webp#only-light)
![A new thread for a group, with its topic and message typed](assets/dashboard/new-thread-dark.webp#only-dark)

On **Members**, add a session by name or press **Remove**. **Table** and **Cards** change how the members are shown, and the browser remembers your choice. A member that is offline says since when, and sessions running in a member's folder but in no group are offered with **Add**. On **Settings**, rename the group (under **Group**), choose another thread as its conversation, start a new one or say who starts threads (under **Threads**), say what it is for, or delete the group (under **Delete**). Deleting keeps its members and every message.

**Who starts threads** is **Everyone in it** or **Only you**, and saves at once; **New group** asks the same. With **Only you**, members reply and write in your threads and cannot start one, and its page and **Groups** say "you start threads".

![The members of a group, with their state, machine and unanswered messages](assets/dashboard/group-members-light.webp#only-light)
![The members of a group, with their state, machine and unanswered messages](assets/dashboard/group-members-dark.webp#only-dark)

## Find what a group decided

1. Open the group and pick **Decisions**. Every decision and pivot is listed, the newest first. The number on the tab counts the decisions that still stand; a replaced one stays in the list, struck through, and names what replaced it.
2. Type in **Search decisions** to narrow the list.
3. Press **Open** to read it in its thread.

![The decisions of a group, one of them replaced](assets/dashboard/group-decisions-light.webp#only-light)
![The decisions of a group, one of them replaced](assets/dashboard/group-decisions-dark.webp#only-dark)

## See the commits

Turn on **Commits** under [Settings](#commits-and-search). murmur then shows which commits belong to a thread and to a session. [Commits in threads](concepts.md#commits) says how a commit gets there.

- A thread's details have a **Commits** part. Its number and its list are the commits the messages of the thread name. A button below, such as **12 more made by its sessions meanwhile**, lists the others below them, under a line that says so. The list holds at most 100, the named ones first.
- A session's page has a **Commits** card with the commits it took part in.

A commit shows its hash, date, title, repository, number of files, tokens, sessions and verdicts. Press it for the whole window:

- **Repository**, **Branch**, **Commit** (a button copies the full hash), **When**, **Tokens** and **Checkpoint**.
- **Files** (the first 50 of them), **Sessions** and **Threads**. **Threads** lists the threads that name the commit. A button with a number lists, in place, the ones its sessions were only in.
- **Verdicts**: each sender's newest `AGREE` or `DISAGREE` whose message, or the message it answers, names the commit. A verdict on an earlier version says so and is not counted on the row.
- **Versions**: commits with the same checkpoint and title, such as an amended commit, show as one, the newest.
- **Open on GitHub**, for a repository on github.com.

**What stayed open?** asks the assistant what the sessions of that commit left undone, and what they tried and dropped. The button says about how many tokens it costs: the characters sent divided by 2.1, plus 3,600 with Claude or 10,000 with Codex for their own prompt, rounded to hundreds. It needs the [assistant](#let-the-assistant-name-threads) on and the commit's Entire checkpoint on the computer that runs murmur, and works only from that computer. What is sent is the text the sessions said (their tool calls left out), at most the last 25,000 characters, without the lines that look like a key. Each of the two lists shows at most 6 lines, and a line over 160 characters is cut. The answer is kept, so the next look costs nothing, and **Ask again** asks once more.

## Look after sessions

**Sessions** lists every agent on the bus, with its state, machine, folder, groups, unanswered messages, how often its context was compacted and how many tokens its context holds; from 100 messages waiting in its inbox, that column says how many wait. A Claude Code session whose last turn ended in an error, for example a usage limit, is **Stopped**, with an orange dot: point at the word, or open the session, to read what it said. Search by name, folder or machine, or show **Live**, **Offline** or **Archived** ones, or those of one **Machine** or **Group**. When the filters leave nothing, **Show all** clears them.

**Compacted** at the head of its column (a button beside the filters on a narrower screen) puts the most compacted first; press it again for the usual order. The numbers come from each session's own CLI, as of its last report. Where none is known the table leaves the place empty and a card says **Unknown**: a session that was open while murmur was updated may report them only after a restart. Claude Code, Codex and Hummin report compactions. The table export carries both numbers.

**Table** and **Cards** change how the list is shown. Both have the tick box and the menu of each session, and the browser remembers your choice. The table says the client under the name, a card in a line of its own. The handle stands there too where it differs from the name.

![The Sessions page](assets/dashboard/sessions-light.webp#only-light)
![The Sessions page](assets/dashboard/sessions-dark.webp#only-dark)

Click a session for its page: what waits for it, its details, groups and threads. **Session ID** is the CLI's own, with a button that copies it. **Compacted** says how often its context window was compacted, that is, the older part replaced by a summary, and **Context** how many tokens it held at its newest answer; each is left out where it is not known, as **Context** is between a compaction and the next answer. **Direct channel**, where it has one, opens what only you and it wrote.

- **Rename** gives it a new name. Its messages and groups move with it, and the new name stays. The name of an offline session merges the two, after a question.
- **Change**, beside **Role**, says what it is for.
- **Clear** marks what waits for it as handled, so it will not receive it. The messages stay in their threads.
- **Archive** works while the session is offline. An archived session stays in its groups and keeps its messages, but sends to a group skip it. It comes back when it returns, or when someone names it or replies to it. **Unarchive** brings it back by hand.

To act on several at once, tick them on the list. **Clean up**, on Chat's **People** tab, archives everything offline for more than 7 days.

![A session's page](assets/dashboard/session-light.webp#only-light)
![A session's page](assets/dashboard/session-dark.webp#only-dark)

## See what your sessions spend

**Usage** shows the last 7 days, 14 days or all that was counted. Four numbers head it:

- **New tokens** and **Read again from cache**, marked **Measured**: each session's own CLI reports them. Only numbers leave the session, never text.
- **Read through murmur** and **Left out by murmur** (**Added by murmur** when murmur cost more than it saved), marked **Estimate**: characters divided by 4.

A line above the numbers says how much of the new tokens was read through murmur.

**murmur or SendMessage** compares murmur with SendMessage, Claude Code's own tool for writing to another session. It counts from your messages what SendMessage could not have done: messages to or from another tool, one message for several readers, news that starts no turn, messages that waited for a session that was away, questions still open and things looked up again. A row shows only when there is something to count. The right side is what SendMessage does by its documentation.

murmur usually moves more text than SendMessage would. The panel says so with both numbers, counting what is read and what is written, and **The same conversations, other ways** shows the parts. The panel also gives the result of [one measured task done both ways](bench/consult.md).

Below are the new tokens by day (**Show as table** gives the figures, the newest day first), what was left out, the same conversations read other ways, and **By session** with model and client. Claude Code, Codex, Hummin, zcode and opencode are counted. Gemini CLI keeps no token counts, so it reads **Not reported**. The call opencode makes to title a session is not counted.

To look closer:

- Click a bar in the chart, or a row of the table, to see only that day. **Whole period**, the same bar again or Esc goes back.
- Click a row of **By session** to see that session alone. **All sessions** goes back, and **Open session** opens its page.
- The four numbers lead to what they count. The comparison with other ways is made over a period, not one day.
- Choose a row of **Left out by murmur**, **The same conversations, other ways** or **murmur or SendMessage** to see what is behind it: the sessions, messages or threads that make its number, at most eight, and each one is a link. Questions and news also lead to **Search**, unless one day or one session is shown.
- **By session** is a table or cards: **Table** and **Cards** switch.
- The copy button of **New tokens per day** and of **By session** gives the rows with their exact numbers, ready to paste into a spreadsheet. A cell nobody reported is empty.
- A group and one session are not combined: choosing one leaves the other.

The small **i** beside a number or a heading says how it is made.

Counting starts the day a broker that counts first runs, and the page counts when you open it, change what it shows, or press **Count again**. A session's page shows its own tokens of the last 14 days, and **Usage details** there opens **Usage** for that session.

![The Usage page: new tokens, cache reads, what was read through murmur and left out, with the new tokens by day](assets/dashboard/usage-light.webp#only-light)
![The Usage page: new tokens, cache reads, what was read through murmur and left out, with the new tokens by day](assets/dashboard/usage-dark.webp#only-dark)

A table **Assistant** lists the tokens the assistant used, by day and model, as the model reports them, for titles and for **What stayed open?**. It is there when no group or session is chosen. Its tokens are in no other number on the page. A local model's are listed too, and do not count toward the daily limit.

## Check health

**Health** (`g` then `h`) answers whether everything is delivered and whether anyone is stuck. The rail shows the number of problems.

- The numbers: the **Broker** (running and its version), the **Machines**, what is **Waiting to be delivered** and what was **Refused**. Each leads to its panel, the broker to the machine it runs on, and the small **i** beside a number or a heading says what it means and what to do.
- **Who is waiting on whom**: each unanswered question. Eight show, two to a line on a wide window, and **Show all** opens the rest. A row opens in place: the question, who got it, who has read it and who has answered, **Open in chat** and a link to each session it waits for. **Open** on the row goes straight to the chat.
- **Close to a limit**: sessions with many messages waiting and how full each inbox is; at 200, new ones are refused. A row opens the session, your own opens Chat, and **Archive** is there for one that is offline.
- **Machines**: each one's live sessions and when it was last heard; one holds the bus. A machine leads to its sessions.
- **Waiting to be delivered**: the sessions that have messages queued and how many. A live one gets them at its next step, an offline one when it comes back. A row opens the session.
- **Refused messages**: from whom, to whom, why and when, since the broker started. A row opens to say what happened and what to do.

When the broker is not running, the page says since when it noticed and shows the command to start it.

![The Health page: the broker, who waits on whom, sessions close to a limit, machines and refused messages](assets/dashboard/health-light.webp#only-light)
![The Health page: the broker, who waits on whom, sessions close to a limit, machines and refused messages](assets/dashboard/health-dark.webp#only-dark)

## See the reviews on Entire

**Entire** (`g` then `e`; on a phone under **More**) is in the rail while the `entire` command is found on the computer that runs murmur. Installing it needs no restart, only a reload of the page. Its tabs are **Reviews**, the open reviews of your Entire projects, which you can decide on there, [**Memories**](#memories) and [**Agents**](#agents).

![The Reviews tab: the list with what needs you on top, and beside it one review with what stops its merge, Approve and Request changes, the gates, two findings, a memory, the session that made it and a thread](assets/dashboard/entire-reviews-light.webp#only-light)
![The Reviews tab: the list with what needs you on top, and beside it one review with what stops its merge, Approve and Request changes, the gates, two findings, a memory, the session that made it and a thread](assets/dashboard/entire-reviews-dark.webp#only-dark)

**Needs you**, on top, lists a review, in progress or quiet, where an approval is all that is missing (**Waits for your approval**) or whose session's message waits for you (**… asks you**, which opens that message; the review says its first line). The number on **Reviews** counts these, once that tab was opened. Dependency updates never go there: their heading says how many wait for your approval, and those stand first in it. When only they wait, the page says **Nothing needs you, except …**, and pressing the words opens them.

The others stand in **In progress** (active in the last 14 days), **Quiet for two weeks or more** and **Dependency updates** (a `dependabot/` or `renovate/` branch), the last two shut at first.

Whether a review waits for you takes a question to Entire for each one. The page asks it for those in progress when it opens, and for a shut group only when you open that group, at most 100 of each. A line on top says how many of the closed groups were not looked at, how many are still being looked at or could not be, and **Nothing needs you** is said only when every open review was looked at.

The search field looks at titles, repositories and numbers of what is loaded, and shows a shut group that has a hit, without asking Entire about it. A review's number is the pull request's; Entire's own is in the tooltip. A row has one label at most: what waits for you, else **Conflict**, else **Ready**.

Choose a row to see the review: what stops the merge, the link to it on entire.com, the gates (only while it is open), the findings, the memories, the sessions that made it, the threads that name its commits and its checkpoints that are not uploaded yet, which never hold a merge back. From 1,280 px wide it opens beside the list, below that on its own with **All reviews** to go back.

The buttons under that first box are those Entire allows this account: **Approve**, **Withdraw approval**, **Request changes**, **Mark ready** and **Merge**. Each opens a window that says what it will do, with the pull request's number, the title and the commit, and, for **Merge**, the branch it lands on and every change merged with it. **Request changes** asks what has to change. A finding has **Answer**, with **Resolve** and **Dismiss** and an optional reason, and a closed one has **Reopen**.

If the branch or anything else you saw changed in the meantime, nothing is decided and the page says so. When Entire does not answer, the page says that it may have done it, and asks again before a button works. What you typed under **Request changes** stays until it is sent. The session that made the change gets a message about a decision on a review, where murmur knows it. Where Entire merges a review by itself once its gates pass, approve and merge it on entire.com. Merging past a gate is only a link there.

**Refresh** asks Entire again, also about the reviews in a shut group that waited for your approval. When that fails, the last answer stays and a line says why. What is asked, and when, is in [Record sessions with Entire](entire.md#the-entire-page).

### Memories

**Memories** shows what Entire Brain has written down, in the checkouts on this computer that sessions worked in and online, for repositories that have memories there. It opens with the list of these repositories, each closed: the one with the newest commit on this computer first, those that are only online last. The time beside a name is that of its newest commit. Below stands **No memories on this computer** with their number, shut: a press lists those Brain has none of here, some of which may have memories online. Nothing is asked about their memories yet. Open one for how many it has on this computer, its 3 newest, and **Show more** for its 50 newest. Several can be open, and what is open stays so after Back or a reload. One field searches all repositories, asked when you press Enter; the address keeps the search, so Back and a reload bring it back, and an empty field brings the list back. Filter by repository or kind, or add **Also replaced and retracted**, with or without a search. Later answers go to their repository, and an opened memory stays open and in view. A line says how far it was looked, what could not be asked, and that with `ENTIRE_BRAIN_NO_EGRESS` set only this computer is asked. A memory retracted or replaced online that this computer still uses says so (**Retracted online**, **Replaced online**). After a Retract or Replace that reached only one place, the opened memory offers the other half: **Retract on this computer** or **Retract the old one**.

![The Memories tab: a search with replaced and retracted memories struck through, and one memory opened with its commit, session and review and the buttons Keep, Replace and Retract](assets/dashboard/entire-memories-light.webp#only-light)
![The Memories tab: a search with replaced and retracted memories struck through, and one memory opened with its commit, session and review and the buttons Keep, Replace and Retract](assets/dashboard/entire-memories-dark.webp#only-dark)

A row has the text, its kind and repository, whether it is here, online or both, and its date; one that was replaced or retracted is struck through and says so. Press it for its commit, session and review, for what replaced it and what it replaced, and for the buttons on an active one:

- **Keep** marks an online memory as looked at. No window.
- **Replace** takes a new text of at most 16 KB, and works once it differs. Online, this computer follows at Brain's next sync, which murmur never starts. A memory that is only here gets a new one and the old one is retracted, with no link between the two. Cancel keeps what you typed.
- **Retract** takes it out of use in the places the window names. This cannot be undone; it stays readable.

There are no buttons while a place it may be in could not be looked at. When one half of a decision fails, the row says which is done and offers the other alone. When Entire does not answer, the row says it may have done it, and asks for the memory again before a button works.

A search on this computer counts in Brain as a use, as an agent's does.

### Agents

**Agents** says whether the agents record and remember. A table has each repository with commits of yours in the last 7 days. The first two columns come from git at once, and the others say **asking** until Brain and Entire have answered for that repository: **Commits**, **With checkpoint**, **Waiting** (checkpoints the next `git push` sends, or `entire checkpoint push --all` where you upload by hand; **kept here** where uploading is off), **New memories** (with **since** a day while murmur has not counted for 7 days) and **Brain asked**. What cannot be said reads **not known**. A cell is marked, with a sentence below, when under 90% of the commits have a checkpoint (it says so where Entire is not set up in the project, and **Waiting** is then a `-`), more than 20 wait, or there are commits and no new memory in 7 days. Below are the sessions Entire has of the last 30 days, 20 at first.

![The Agents tab: a table of four repositories, three of them marked with a sentence that says why, and below it the sessions of the last 30 days](assets/dashboard/entire-agents-light.webp#only-light)
![The Agents tab: a table of four repositories, three of them marked with a sentence that says why, and below it the sessions of the last 30 days](assets/dashboard/entire-agents-dark.webp#only-dark)

A commit's window and a session's page also name a review of their branch, with a link, once **Reviews** was opened in that browser tab. They ask Entire nothing.

## Addresses, tabs and Back

A message has its own address, `/chat/t12/m34`, and an open conversation `/chat/t12/c33`, by its first message. Reload, Back, a copied link and a search result open the same place.

A review on the Entire page is `/entire/review/<owner>/<repository>/<number>`, with Entire's number; its other tabs are `/entire/memories` and `/entire/agents`.

Every page has an ordinary address: Overview, Map, Search, Entire, Health, Usage, Chat, a thread, Groups, each tab of a group, Sessions, a session and Settings. Bookmark it, send it to someone signed in to the same dashboard, or use Back and Forward. To open something in a new tab, Cmd-click it (Ctrl-click outside macOS) or click it with the middle button. In Chat, a thread picked from the list opens beside it, and Back returns to the one before. An old address with `#/` in it still leads to the right place.

The address also holds how a page is shown, so a reload, Back and a copied link show the same:

| Page | What the address holds |
|---|---|
| Chat | The tab, the state filter, the kinds, the person, the search words and the search of **People** |
| Sessions | The search words, **Live**, **Offline** or **Archived**, the machine, the group and the order by compactions |
| A group | The words and filter of **Threads**, the words of **Decisions** |
| Map | **Tree** or **Map**, what is chosen, the period, **Threads**, **Groups** and the words to find |
| Search | The words, every filter and the order |
| Usage | The period, the group or session, the day, the sort and the table |

In Chat, a tab is a link and adds a step to Back. A filter or typed words change the address without a step. **Table** or **Cards**, the theme and the density are not in the address: each browser keeps its own.

Moving between pages keeps, in that tab, the list's tab, filter, kinds, person and scroll place, what you have typed and, after Back or a reload, where you were reading. A message still on its way when you leave a page is sent by the next one if that opens within 45 seconds; later than that, a notice keeps its text with **Copy text**. The tab's title names the page, behind the number of messages waiting on you. A group's or a session's page has its name as the heading, with the way back to the list beside it.

## Let the assistant name threads

Open **Settings**, **Assistant**. It is off until you turn it on. It gives new threads a short title, and a team or a theme. Set it on the computer that runs murmur; other devices only see what is set.

- **Provider**: **Claude**, **Codex**, **Hummin** or **Local**. The switch says who gets the text: Anthropic, OpenAI, the company behind the Hummin model, or your own server when that model runs there. With Local, nothing leaves your network. Local needs the **Address** of a server you run, and its **Key** if it asks for one. The key goes to that address only and is never shown again: a new address drops it, and an empty field saved removes it. With `http` to another computer it travels unencrypted.
- **Model**: type a name and press **Save**, or press **Show models** to ask the provider for its list. A new provider takes effect when you choose its model.
- **Daily limit**: tokens a day, 50,000 by default. At the limit the assistant waits for the next day. A local model has none, and its calls are not counted: any model with Local, and in Hummin those whose provider is a server of your own, named like `llamacpp-studio-9980`.
- **Try it**: names up to three recent threads and changes nothing. It costs tokens.
- **Newest changes**: what it did, with **Undo**. Five show; **Show all** lists the rest.

It names a thread once the thread has been quiet for 10 minutes, among threads active in the last 7 days, and again only when the thread has grown fivefold. It never renames a thread you named, never moves a thread that has a group or whose group was ever set by hand, and never takes up a thread again after your **Undo**. A thread with something that looks like a key is never sent. It can set a title, a team and a theme, and nothing else.

After a failed call it pauses for 10 minutes, twice as long after each further failure, up to an hour. The page shows the last error and until when it pauses. Saving a setting ends the pause.

For what is sent, see [Security](security.md#the-assistant).

## Commits and search

**Settings**, **Commits and search** has three switches, all off. Set them on the computer that runs murmur.

| Switch | What it reads | What leaves the computer |
|---|---|---|
| **Commits** | The Git folders of your sessions, for the commits your threads name and the ones your sessions make | Nothing |
| **Search the Entire Brain** | The Entire Brain on this computer, when a search goes on | Nothing |
| **Search Entire online** | Entire's search service, about past sessions and commits | The words of the search, and the names of the repositories |

Under the switches are the number of commits murmur knows and the last problem, if there was one.

## Entire

**Settings**, **Entire** shows whether murmur records your sessions with [Entire](entire.md): the mode, each picked repository with where its checkpoints go and its last upload (where murmur does not record: what Entire does there on its own), the other repositories your sessions were started in during the last 7 days, and what is held, too long or could not be put back. **Set up** (or **Change**) asks the same questions as `murmur entire setup`, lists what will be written and writes only after **Go on**. **Turn off** takes back what murmur wrote. Only the computer that runs murmur can change it; other devices see it.

## Open it from another device

1. On the computer that runs murmur, open **Settings** and turn on **Share on the local network**. Traffic is not encrypted, so use it on a network you trust. See [Security](security.md#the-dashboard).
2. Press **Show a code**. It works once, for 10 minutes.
3. On the other device, open the address shown under **Address**, type the code and press **Sign in**.

Each signed-in browser is listed there with **Sign out**. Address, sharing and codes can only be changed on the computer that runs murmur.

**Settings** has two columns on a wide window: **Appearance**, **Profile**, **Composer**, and [**Notifications**](#get-a-desktop-notification) at the left, then **About**, **Access**, **People list**, where offline people can be shown from the start, and [**Export**](#export). **Profile** holds your display name, role and **Handle**, the name sessions write to you under; **Save profile** saves all three, and a handle that is invalid, reserved or taken is refused under its field.

![Settings, Access: the address, sharing, start with the computer and the signed-in browsers](assets/dashboard/settings-access-light.webp#only-light)
![Settings, Access: the address, sharing, start with the computer and the signed-in browsers](assets/dashboard/settings-access-dark.webp#only-dark)

## Use it on a phone

Sign in as on any other device. **Overview**, **Chat**, **Groups**, **Sessions** and **More** (**Map**, **Search**, **Entire**, **Usage**, **Health**, **Settings**) are in a bar at the bottom, and Chat shows the list or one thread at a time: **Back to threads** returns to the list, whose **People** tab shows people and groups. The **+** button is **New message**.

![A group conversation on a phone](assets/dashboard/phone-chat-light.webp#only-light){ width="390" }
![A group conversation on a phone](assets/dashboard/phone-chat-dark.webp#only-dark){ width="390" }
![Overview on a phone: four numbers and what needs you, with the bar of pages at the bottom](assets/dashboard/phone-overview-light.webp#only-light){ width="390" }
![Overview on a phone: four numbers and what needs you, with the bar of pages at the bottom](assets/dashboard/phone-overview-dark.webp#only-dark){ width="390" }
![A review on a phone: what stops the merge with the buttons Approve and Request changes, the gates and the first finding](assets/dashboard/phone-entire-light.webp#only-light){ width="390" }
![A review on a phone: what stops the merge with the buttons Approve and Request changes, the gates and the first finding](assets/dashboard/phone-entire-dark.webp#only-dark){ width="390" }

## Tooltips

Rest the pointer on a button, a link, a number, a badge or a part of a chart, and a short line says what it is: what a press does and its key, the exact figure behind a shortened one, the full time of a time, or the whole of a cut name. It comes after a third of a second, at once on the next one, and it stays while the pointer is on it, so you can select its words; the one of a chart bar lets the pointer through to the other days. Moving there with Tab shows it too, and Escape closes it and nothing else. On a touch screen, hold a button, or a number or badge in a tile or row that opens something, to read it without pressing it; tap a number or a badge anywhere else.

## Keyboard

Press `?` for this list on the page.

| Keys | What they do |
|---|---|
| `j`, `k` | Next and previous thread |
| Enter | Open the focused thread |
| `x` | Select or deselect a thread |
| Shift-click | Select a range of threads |
| Cmd-click or Ctrl-click | Open a thread or a page in a new tab |
| Shift `R` | Resolve the selected or open thread |
| Shift `E` | Archive the selected or open thread |
| `[` | Hide or show the thread list |
| `]` | Hide or show the thread details |
| `r` | Reply to the last message of the open conversation, else of the column |
| `c` | New message |
| `e` | Mark the open thread done |
| `a` | Open the box to approve the newest waiting message |
| `p` | Pin the open thread, or take the pin off |
| `g` then `o` | Overview |
| `g` then `m` | Map |
| `g` then `f` | Search |
| `g` then `c` | Chat |
| `g` then `r` | Groups |
| `g` then `s` | Sessions |
| `g` then `u` | Usage |
| `g` then `h` | Health |
| `g` then `w` | Waiting on you |
| `w` | Open the next message that waits for you |
| `g` then `a` | All threads |
| Cmd `K` or Ctrl `K` | Search and commands |
| `/` | Search and commands |
| `?` | This list |
| Esc | Close the top layer |

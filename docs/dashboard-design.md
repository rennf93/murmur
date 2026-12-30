# Dashboard design

What to know before changing the page in `dashboard/`. It is plain HTML, CSS and ES modules with no build step, served under a strict Content-Security-Policy, and agent text only ever becomes text in the page.

## Motion

The stylesheet has three curves and three durations; use them.

1. Motion explains a change. If nothing changed, nothing moves.
2. Nothing loops, except a loading placeholder and the dot while reconnecting.
3. Nothing waits for an animation: a click during one works, and the interrupted one ends quietly, with no error in the console.
4. With reduced motion on, every change is instant and nothing is lost.

| What | How |
|---|---|
| Page change | The content fades and rises 6 px while the rail stays, 220 ms, as a view transition |
| New message window, search, panels | They fade in and settle into place with CSS transitions |
| A menu | Grows from its button, and leaves faster than it came |
| A message arrives, or a link lands on one | A wash marks it, 1.2 s |
| A delivery mark changes | The new one turns in |
| A number changes | It rolls into place, never on load |
| A thread moves in the list | It glides from its old place, 250 ms |
| A switch | The knob springs across |
| Table or cards | The content fades over, 200 ms; the switch keeps the focus |
| The map | New points settle and the camera glides to what is chosen, 350 ms; a new message lights its line once. With reduced motion the finished picture shows at once |
| The theme | The new one spreads from the theme button, as a view transition |

A browser without view transitions changes pages and themes at once. Nothing else depends on them.

## Every screen

Lengths are in `rem`, so text, spacing and controls grow together. A length of 1 or 1.5 px is a hairline and stays in px, and so do the conditions of `@media`. In code, `px(n)` in `dom.js` says what `n` px of a laptop are on this screen.

| Window | 1rem | Body text |
|---|---|---|
| up to 1759 | 16 px | 14 px |
| 1760 to 2199 | 17 px | 14.9 px |
| 2200 to 2999 | 18 px | 15.8 px |
| 3000 and up | 20 px | 17.5 px |

These are for a browser whose own text size is 16 px; another one scales them all. No text is under 12 px on a laptop, except a count in a round badge and the bar at the bottom of a phone: 11 px. The tree grows with its card instead, from 14 to 24 px, with everything in it in `em`. The map's picture is drawn in units of a sixteenth of a rem, so its names and points grow with the text.

| Width | Layout |
|---|---|
| 320 to 767 | The rail is a bar at the bottom. One column, one pane of Chat at a time. Text fields use at least 16 px, so a phone does not zoom in. Pages are one column, 12 px between blocks, numbers two to a line; Right now leaves out folder and legend. |
| 768 to 1023 | The rail is at the side. Chat still shows one pane at a time. Pages are one column, 16 px between blocks. |
| 1024 to 1279 | Chat has two panes: the list, 312 px wide, and the thread. The details open over the thread. From here up, Overview, Health, Settings, a group's settings and a session are two equal columns (Health sets who is waiting over the full width, two rows to a line), and no panel moves as the width changes. The columns end on one line where they hold panels of three rows or more, or a chart: those share what is left over. A smaller panel keeps its height. Sessions names the folder under the session. The map's list and the matches by name of Search stand beside the picture and the results, 360 px wide; below 1024 the list is under the picture and the matches are over the results. Pages are at most 136rem wide, which is nearly all of a 27-inch window. |
| 1280 to 1759 | Chat's list is 352 px wide and the details are a 300 px column in the thread view, open from the start at 1600 px. |
| 1760 and up | Message text is at most 55rem wide. |

From 1024 the list and the details fold away with their buttons or `[` and `]`. On a touch screen every control has at least 36 px to hit.

From 1024 each side panel has a handle (`edge.js`): a `separator` over its edge line, 9 px to hit and 24 for a finger, where it stands half outside its panel and no control lies under it. The chosen width is kept in rem as `--w-<panel>` on the root, set before the first paint by `theme.js`; the CSS `clamp()` holds the limits, so a narrower window shows less and keeps the choice.

| Panel | Usual | Least | Most |
|---|---|---|---|
| List (`murmur-w-list`) | 22rem, 19.5rem under 1280 px | 15rem | 40rem, 36vw |
| Details (`murmur-w-info`) | 18.75rem | 15rem | 40rem, the view less 24rem |
| Conversation (`murmur-w-conv`) | 26vw from 26.25 to 40rem | 22rem | 60rem, the view less 24rem; where it lies over the thread, the thread's width |
| Map list (`murmur-w-map`) | 22.5rem | 18rem | 40rem, 45vw |

## States

Every page handles these:

- Loading: a skeleton the size of what replaces it, shown only after 150 ms, so a fast page never flashes.
- Empty: one line and, where there is one, one action, in the middle of the room both ways. `none()` in `rows.js` is that line; `empty()` in `dom.js` adds an icon and a title.
- Broker away: the last data stays, dimmed or marked, with the reason, and everything reloads when the broker is back.
- Error: what failed and **Try again**.

Keyboard, focus and screen reader behavior are part of each state.

## Tooltips

There is one, in `windows.js`, and no native one. Give an element `tip` in `h()` (`data-tip` in HTML or SVG); an icon-only button with an `aria-label` has its label. The line says what the text beside it does not, in about 80 characters, and never holds the only copy of what someone needs to act. It is a description, not a name: an element still needs its text or label. A key named in one comes from `keymap.js`, which the key handler and the shortcuts window also read. It shows after 350 ms (at once within 500 ms of the last), on keyboard focus, or after a 500 ms hold on touch, never covers its control or leaves the window, and closes with Escape, a press, or when its control goes away.

It stands 6 px above what one sees of its control, or below where there is no room: above the bar of a chart, not above its column, and centred on the words of a name, not on its cell. On an entry of the rail and on a person in Chat's list it stands to the right, so it covers none of the others. The one of a chart bar lets the pointer through to the other days.

In a table or card, a name that leads to its own page has one only when it is cut or stands under a display name.

`scripts/ui-check.mjs` fails on a link, button, badge, number, time or chart part without one, unless its `NO_TIP` list names it with a reason (at most 15 entries). It also fails when a tooltip only repeats the text beside it, and when the one of an entry in the rail or in Chat's list covers the next entry.

## How a page is made

Every page is a document of its own, and a page change is a link the browser follows.

| File | What it holds |
|---|---|
| `pages/<name>.html` | The page's `<title>`, `<main>` and `<script>`. The server puts them into `frame.html`, which is everything the pages share, and marks the page's entry on the rail. |
| `pages/<name>.js` | Calls `start(page)` from `frame.js`, which does what every document does (sign-in, live updates, windows, keys) and hands the page the parts of its address. `open(host, args)` draws the page and `refresh()` runs when the data may have changed. |
| `links.js` | The only file with addresses. Build a link with it, read the current address with `where()` and leave with `visit()`. |
| `handover.js` | What one page leaves for the next, such as the notice of what was just done. It is read once. |
| `state.js` | The shared data, and `redraw` and `onRedraw`: the module that draws a part registers it, and code below it asks for a redraw without importing it. |
| `store.js` | Loads the shared data and is the only module that changes it. |
| `export-source.js` | What an export reads, asked of the server's routes. No DOM: `get(path)` is handed in. |
| `attach.js` | Files on a message box: the limits, a picture redrawn, the upload, the chips, paste and drop. |
| `attached.js` | Files on a message: loading a picture into a `data:` address with a small cache, the row under a text, a picture shown whole, saving. |
| `download.js` | The download button, its format menu, the one export that runs and the saving. The other `export-*.js` modules, the same ones `murmur export` uses, load with `import()` when a format is chosen. |

A new page needs its two files in `pages/`, its address in `links.js` and its route in `src/dashboard.ts`. No page script imports another page script.

Chat alone changes what it shows without a new document: choosing a thread swaps it beside the list and moves the address with `history.pushState`.

`test/dashboard-modules.test.ts` holds the shape: every import exists, no import cycle, no import of a page (an `import()` has to exist and counts for cycles, but no page preloads it), the limits on the size of files and functions, and no change to shared data outside `store.js`. `test/dashboard-links.test.ts` holds the addresses.

## Addresses

1. The path names the thing. What stands after the `?` says how it is shown: tab, filter, search words, sort, period. The default is left out, so a page as it opens has a bare address.
2. A tab is a real link: it opens in a new browser tab, adds a step to the history, and Back returns to the one before. A filter, a sort and typed words replace the entry (`askFor` in `links.js`).
3. The page reads the address when it opens and on `popstate`, so a reload, Back, Forward and a copied link show the same. The address wins over anything kept.
4. A value nobody knows is the default, without an error.
5. A conversation beside a thread is a place: in Chat `/chat/t12/c33`, on a page that borrows the thread view `?c=33`. A message in one is `m34` in the same two forms. Back closes it (`conversation.js`).
6. A taste, not a place (table or cards, density, theme) is a preference of the browser (`prefs.js`), not part of the address.

## Links

A name, a group or a count on screen is a real link, so a new tab works and Back returns to the same place. `people.js` has the one helper for each: `nameLink`, `faceLink` (out of the keyboard's way, the name beside it is the link) and `groupBadge`; a message id under **References** links to the current thread, and `conversation.js` goes on to the thread the message is in; a tile's number is `tileNum` in `rows.js`. The owner and a handle nobody has stay text. Inside message text, `prose.js` links ids and tags only.

## What waits

The pill in the top bar (`waiting.js`) is a link to the next waiting message, hidden at none. The walk is `nextWaiting` in `store.js`: the first one after the message that is open, by time and then id, and after the last the first. `owed()` there is the list, oldest first. The place is kept in the tab (`sessionStorage`), wherever the reader goes, and the pill also stands in the head of the conversation on a phone. The message it opens is answered by the conversation box. After a click with a mouse the box takes the keys; after `w` or a finger it does not, so `w` goes on. While the address still shows that message, a letter that is no shortcut moves the focus into the box and `e` marks that message alone.

## Answers with one press

`answers.js` alone decides which buttons a message gets, from its kind and text, without DOM, and which sentence a Yes answers. New words on a message are said once, as `redraw('edited', id)`. `answer-press.js` draws them for Chat and Overview and holds the one answer that counts down. The pressed button stays where it was: the answers stand at the left of a line of their own, and only what comes after them moves. The countdown is said once; with reduced motion the number stands without the bar. An answer goes out the way every message does (`sendReply` in `box.js`), so a page that is left sends it and the next one makes sure.

## Tables and cards

Groups and Sessions show the same data as a table or as cards (`layoutSwitch` in `rows.js`): same order, filters, actions and selection. One function draws each piece of data for both. Cards are a grid of `minmax(300px, 1fr)` columns, one height per row; a short last row leaves empty cells.

## Explanations

`why(title, ...lines)` in `explain.js` is the small "i" that opens a window saying what a number or panel is, where it comes from and what to do about it, in one to three short sentences.

## The map

| File | What it holds |
|---|---|
| `map-graph.js` | Points, lines and neighbours out of the broker's answer |
| `map-layout.js` | A small force layout with no dependency: points push apart, lines pull, everything is drawn to the middle. Start places come from the names, so the same data gives the same picture. At most 300 points |
| `map-draw.js` | The SVG and the legend. Points keep their size; the distances stretch |
| `map-view.js` | Camera, pointer, drag and zoom, and the settling frame by frame |
| `map-picture.js` | The drawing on screen as an SVG of its own, its computed styles written into it, for an export |
| `map-tree.js`, `tree-rows.js`, `tree-talks.js` | The tree: what hangs under what and which group is open; its rows; the conversations of an open thread |
| `strands.js`, `tree-roots.js` | The strands of the tree: their curves, sides and heights, without the DOM; measuring and drawing them in one SVG under the rows. From 1024 px wide the first level hangs on two sides, placed by measured heights; a new strand draws itself in 350 ms, at once with reduced motion |
| `map-panel.js` | The same things as a list. The SVG is hidden from screen readers, so this list is how the keyboard and a screen reader use the map |

Points keep their place while the page is open: new data only adds the newcomers, and a dragged point stays under the pointer.

The search page and the search window share `search-query.js` (filter words, address, request, marks); `search-results.js` draws the page's hits.

## The message box

The box under a thread, the one under a conversation and the New message window are one composer. A thread's box starts a new conversation and is addressed to what you chose in it, else to the group whose conversation it is, else to the participants. What you chose is part of the draft, and drafts survive a change of page and a reload. Send takes the message out of the box at once, so one press never sends it twice. A message that fails comes back with the reason: to the thread box or the open window it was written in, or under New message if that window is gone. It never replaces newer text, so a thread that has some offers the failed text to copy, and it never joins text meant for someone else.

Every box has the same tray of files (`attach.js`), above its toolbar. A file goes up as soon as it is added and Send is off until all are up; the tooltip says why. A draft keeps ids and names, never content, and an upload under way lives only as long as the document. Where a file is dropped decides the box: the box itself or the thread it belongs to; anywhere else the drop is swallowed.

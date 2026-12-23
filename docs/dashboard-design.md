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
| The theme | The new one spreads from the theme button, as a view transition |

A browser without view transitions changes pages and themes at once. Nothing else depends on them.

## Every screen

| Width | Layout |
|---|---|
| 320 to 767 | The rail is a bar at the bottom. One column, one pane of Chat at a time. Text fields use 16 px, so a phone does not zoom in. |
| 768 to 1023 | The rail is at the side. Chat still shows one pane at a time. |
| 1024 to 1759 | Chat has three panes: people, thread, list. The side columns narrow below 1356 and again below 1100. |
| 1760 and up | Thread details become a fourth pane, the lists are wider and message text is at most 880 px wide. |

Below 1024 the list of people slides over the page. On a touch screen every control has at least 36 px to hit.

## States

Every page handles these:

- Loading: a skeleton the size of what replaces it, shown only after 150 ms, so a fast page never flashes.
- Empty: one line and, where there is one, one action.
- Broker away: the last data stays, dimmed or marked, with the reason, and everything reloads when the broker is back.
- Error: what failed and **Try again**.

Keyboard, focus and screen reader behavior are part of each state.

## Adding a page

A page is a module whose default export is an object; `dashboard/settings.js` is the example.

| Field | Use |
|---|---|
| `id` | Its address is `#/<id>`. |
| `label`, `icon` | Its entry on the rail. |
| `key` | The letter after `g` that opens it, or `null`. |
| `title(args)` | The heading. `args` are the parts of the address after the id. |
| `open(host, args)` | Draws into `host`. It may return a promise; the scroll position is restored after it. |
| `refresh()` | Called when the data may have changed. |
| `leave()` | Called when another page takes over. |

Add it to `PAGES` in `app.js`. Change page only through `go(hash)`, so links, Back and the transition work. What a page needs from the shell is exported by `app.js`.

## The message box

The box under a thread and the New message window are one composer. A thread's box is addressed to what you chose in it, else to the group whose conversation it is, else to the participants. What you chose is part of the draft, and drafts survive a change of page and a reload. Send takes the message out of the box at once, so one press never sends it twice. A message that fails comes back with the reason: to the thread box or the open window it was written in, or under New message if that window is gone. It never replaces newer text, so a thread that has some offers the failed text to copy, and it never joins text meant for someone else.

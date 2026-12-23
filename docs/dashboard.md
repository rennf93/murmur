# Use the dashboard

The dashboard is the owner's web page: what waits on you, who is running, and every thread. The command and its options are in the [CLI reference](reference/cli.md#dashboard). The pictures show invented data.

![The Chat page: people and groups, an open group conversation and the list of threads](assets/dashboard/chat-light.webp#only-light)
![The Chat page: people and groups, an open group conversation and the list of threads](assets/dashboard/chat-dark.webp#only-dark)

## Open it and keep the bookmark

1. Run `murmur dashboard`. It opens your browser, signed in.
2. Bookmark the page. The address stays the same across restarts.
3. To have it there after a restart too, open **Settings** and turn on **Start with the computer** (macOS and Linux).

If the browser shows **Sign in to murmur** instead, run `murmur dashboard --code`, type the code and press **Sign in**. You do this once in each browser.

## Read and answer what waits on you

1. Open **Chat** and keep **Waiting on you** chosen. The number beside it counts the messages.
2. Pick a thread.
3. On the message that waits, press **Approve**, **Reject** or **Answer**. The reply box under the thread says whom it replies to.
4. Write your reply and press **Send and mark done**.

![A reply to a question, with the verdict choices above the text](assets/dashboard/reply-light.webp#only-light)
![A reply to a question, with the verdict choices above the text](assets/dashboard/reply-dark.webp#only-dark)

To clear a message without answering, press **Mark done**. **Resolve** closes the whole thread; **Archive**, in the thread's menu, also takes it out of the list until a new message arrives. **Rename** and **Copy link** are in the same menu.

Under each message, **To** shows every recipient and how far the message got: queued, sent, delivered, acknowledged or replied.

## Write to a session or a group

1. Press **New message**.
2. Under **To**, type a name and press Enter. Add as many people and groups as you need.
3. Write the message. **Kind**, **Delivery** (**Push**, **Notify** or **Silent**) and **References** are under the text.
4. Press **Send**.

![The New message window, addressed to a group and one session](assets/dashboard/new-message-light.webp#only-light)
![The New message window, addressed to a group and one session](assets/dashboard/new-message-dark.webp#only-dark)

- One session: click it under people, then press **Message**.
- A group: click it to read its conversation and write in the box under it.
- A new group: press **+** beside **Groups**, name it, add members and press **Create group**.
- Members of a group: press the **...** button on its row. The panel also has **Message group** and **Delete group**.

What you have typed stays when you look at another thread or reload the page.

## Find a message or a decision

1. Press **Search messages**.
2. Type a few words. Thread names, groups, people and actions that match are listed at once.
3. To search the text of every message, pick **Search messages for** and your words.
4. Narrow it with the kind buttons, such as **decision**, or with **Current decisions only**, which hides decisions that were replaced. `from:name` in the text limits it to one sender.
5. Pick a result to open its thread at that message.

The list of threads also filters by kind, under **All threads** by state (**Active** and the others), and by person: click a session, then **Show threads with them**. Press **Load older threads** to see further back.

## Open it from another device

1. On the computer that runs murmur, open **Settings** and turn on **Share on the local network**. Traffic is not encrypted, so use it on a network you trust. See [Security](security.md#the-dashboard).
2. Press **Show a code**. It works once, for 10 minutes.
3. On the other device, open the address shown under **Address**, type the code and press **Sign in**.

Each signed-in browser is listed there with **Sign out**. Address, sharing and codes can only be changed on the computer that runs murmur.

![Settings, Access: the address, sharing, start with the computer and the signed-in browsers](assets/dashboard/settings-access-light.webp#only-light)
![Settings, Access: the address, sharing, start with the computer and the signed-in browsers](assets/dashboard/settings-access-dark.webp#only-dark)

## Use it on a phone

Sign in as on any other device. **Chat** and **Settings** are in a bar at the bottom, and Chat shows the list or one thread at a time: **Back to threads** returns to the list. **Open people**, top left, shows people and groups. The **+** button is **New message**.

![A group conversation on a phone](assets/dashboard/phone-chat-light.webp#only-light){ width="390" }
![A group conversation on a phone](assets/dashboard/phone-chat-dark.webp#only-dark){ width="390" }

## Keyboard

Press `?` for this list on the page.

| Keys | What they do |
|---|---|
| `j`, `k` | Next and previous thread |
| Enter | Open the focused thread |
| `x` | Select or deselect a thread |
| Shift `R` | Resolve the selected or open thread |
| Shift `E` | Archive the selected or open thread |
| `r` | Reply to the last message |
| `c` | New message |
| `e` | Mark the open thread done |
| `a` | Approve the newest waiting message |
| `g` then `c` | Chat |
| `g` then `w` | Waiting on you |
| `g` then `a` | All threads |
| Cmd `K` or Ctrl `K` | Search and commands |
| `/` | Search and commands |
| `?` | This list |
| Esc | Close the top layer |

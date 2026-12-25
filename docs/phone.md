# Get a notification on your phone

murmur can tell your phone that something waits for you. It sends through ntfy (`ntfy.sh`), a notification service with a phone app. It is off until you turn it on.

## Turn it on

Do this on the computer that runs murmur.

1. Open the dashboard, then **Settings**, **Phone (ntfy)**, and turn on **Phone notifications**.
2. Turn on the switch of a group, or of **Threads without a group**. Each one has its own topic. murmur makes up a long random name for it.
3. In the ntfy app on your phone, subscribe to that topic. The copy button beside the name copies it.
4. Press **Send a test**.

A new group starts switched off. **Change** lets you type another topic (1 to 64 letters, digits, `-` or `_`). If you rename a group, its topic goes with it. If you delete a group, its topic is dropped.

If you change a topic's name, or a thread moves to another group, what stands on the old topic is cleared. If the question still waits, it is sent to the new topic, at the earliest 10 minutes after the last one.

## What you get

- One notification for each conversation where a `question`, an `action` or a `blocker` waits for your answer, the same that the dashboard lists as waiting. A resolved or archived thread waits for nothing. A thread and the threads that go on from it are one conversation.
- It is sent 60 seconds after the message, if it still waits then. What you answer sooner sends nothing.
- At most one is sent for a conversation in 10 minutes. A newer message replaces the one on your phone.
- What already waited when you turned a topic on sends nothing.
- It is cleared once nothing in the conversation waits for you, and when you turn its topic or the whole thing off. After you turn the whole thing off, murmur tries that once and then sends nothing more.

## Your own server

Under **Server**, type the address of your ntfy server: `http` or `https`, a name and a port, nothing after them. Subscribe to the topic on that server in the app. A server that asks for a token takes it under **Token**. The dashboard never shows a saved token again, and **Remove** drops it. A redirect from the server counts as a failure, so the token does not follow it.

If you change the server, the saved token is sent to the new one. Remove it first when the new server must not get it.

## What leaves your computer

murmur sends to the ntfy server you chose, and only to it:

- the topic's name, and a number for the conversation
- the handle of the session that asks, and the group's name
- your token, when you set one

With the **Headline** switch of a topic on, it also sends the first line of the message, at most 120 characters, and a link that opens the thread on your dashboard. The link holds your computer's name and the dashboard's port. Nothing else of the text is sent.

On ntfy.sh, whoever knows a topic's name can read it. With an `http` server that is not on this computer, the token travels unencrypted.

## Limits

- A session runs as your user. One that has a shell can read `ntfy.json` in the murmur home, with the token and the topics, as it can read murmur's `token` file. The bus itself never gives them to a session or to another device.
- Clearing works in ntfy's web and Android app, not on an iPhone.
- ntfy.sh allows 250 messages a day, and clearing one counts as one.
- When the server says it got too many (429), murmur sends and clears nothing for the time the server names, or until the next day when it names none. Then it sends what still waits and clears what no longer does. Another server or token ends the wait.
- After another failure, murmur pauses that topic for 1, 2, 4 and up to 60 minutes. **Settings** says why, and until when.
- The broker does the sending. While it is not running, nothing is sent or cleared. If it stops while a notification is on its way, your phone can ring twice for it, but shows it once.

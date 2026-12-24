# Team chat

Chat gives the team channels, direct messages, threads and file sharing inside the CRM. It is off until an administrator opens **Create → Module marketplace → Chat** and chooses **Turn on Chat**. Everyone on the team then gets Chat in the menu and a shared **#general** channel. Turning it off hides Chat and keeps every message and file.

"AI chat" in the header is a separate feature. It talks to an [AI assistant](studio.md), not to teammates.

## Conversations

- **Channels** are open to the whole team. Anyone can read one, and posting joins it. Use **+** beside Channels to browse, join or create.
- **Private channels** are visible only to the people in them. Others cannot find the name, search the messages or open the files.
- **Direct messages** are between two or more people. The group cannot change later. Start a new message to include someone else.

Type `@` to mention a teammate, or `@channel` for everyone in the conversation. Mentioning someone in a public channel adds them to it. In a private channel, only people already inside are mentioned.

Format with `*bold*`, `_italic_`, `` `code` ``, ```` ``` ```` blocks, `>` quotes and lists. Enter sends and Shift+Enter starts a new line. On a phone, use the send button. Unfinished text stays in that browser.

## Threads

Choose **Reply in thread** on any message. Replies stay out of the channel unless you tick **Also send to channel**. You follow a thread when you start it, reply or are mentioned, and **Threads** lists the ones you follow with their own unread counts. Use **Follow** or **Following** in a thread to change that.

## Screenshots and files

Paste a screenshot into the message box, drop files on the conversation, or use the paperclip. A message can hold up to 10 files of 20 MB each. Larger files belong in [Files](files.md).

Chat files can be opened by whoever can read the conversation. They do not appear in Drive. **Save to Files** makes a separate copy in your own Drive. Files count toward the storage of the person who sent them. An upload that is never sent is deleted after a day.

## Who can read what

| | Public channel | Private channel or direct message |
|---|---|---|
| People in it | Yes | Yes |
| Other teammates | Yes | No |
| Administrators outside it | Yes | No |

Administrators can delete any message they can read. The CRM gives them no way into a private conversation. **Anyone who can open the database, its backups or the file storage could still read everything.** Treat that access accordingly.

Suspending a teammate in **Team** ends their access at once. Their messages stay under their name. Deleting a message erases its text and files for everyone and leaves "Message deleted". Existing backups still hold the original.

Chat has no client or guest access. Do not add a client as a team member to chat with them, because members can see teammates and shared records.

## Live updates

Messages normally appear within a second. The live connection carries only a signal that something changed. Each browser then asks for the messages it may read. If the connection drops, open browsers check every 5 seconds in Chat and every 30 seconds elsewhere, then catch up on what they missed.

- **VM** needs no setup. Caddy passes WebSockets through unchanged. For another proxy, allow WebSocket upgrades on `/api/chat/live`. Run one process per data directory.
- **Cloudflare** uses one Durable Object, which works on the Free and Paid plans. Add the `durable_objects` and `migrations` entries from [the setup guide](cloudflare.md#5-connect-the-resources) to an existing `wrangler.jsonc`. Without them Chat still works by checking on a timer.

A connection closes after an hour and reconnects by itself, which repeats the sign-in check.

## Moving from another chat app

Chat does not import old messages. Keep an export from the old app as a private file if you need the history. Create the channels first, run both for a week, then switch.

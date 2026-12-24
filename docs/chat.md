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

## Contacts, deals and projects

- **Discussion** on a saved contact, deal or project opens a conversation that belongs to that record. Whoever can open the record can read it, checked every time. Reassigning a deal moves access to its discussion too. Discussions you post in, follow or are mentioned in appear in Chat.
- **Link a record** with the link button, or type `/` in an empty message. Each reader sees the name and details only if they can open that record. Others see "You don't have access".
- Linking your own private file asks whether to share it with the people in the conversation now. People who join later need access separately.
- **Create task** in a message's menu adds a task to a project and posts its link in the thread. It needs Projects access and at least one project.

## Alerts

Choose **Turn on alerts** at the bottom of the conversation list on each device. You are alerted about direct messages, mentions and replies in threads you follow. Alerts show who wrote and where, never the message. If you read the message within five seconds, no alert is sent.

In a conversation's details, choose **Every message**, **Only mentions** or **Mute**. Muting also stops emails.

Direct messages and mentions that stay unread for about 15 minutes are emailed, unless an alert was accepted for one of your devices. The email has links and no message text.

On iPhone or iPad, open the CRM in Safari, choose **Share → Add to Home Screen**, and turn on alerts from that icon. Alerts need the same [Web Push keys](mail-setup.md) as Mail, and emails need the workspace sender used for invitations.

## Who can read what

| | Public channel | Private channel or direct message | Record discussion |
|---|---|---|---|
| People in it | Yes | Yes | While they can open the record |
| Other teammates | Yes | No | If they can open the record |
| Administrators outside it | Yes | No | Yes |

Administrators can delete any message they can read. The CRM gives them no way into a private conversation. **Anyone who can open the database, its backups or the file storage could still read everything.** Treat that access accordingly.

Suspending a teammate in **Team** ends their access at once. Their messages stay under their name. Deleting a message erases its text and files for everyone and leaves "Message deleted". Existing backups still hold the original.

In chat, a bot reads only conversations it was added to, public channels included. Elsewhere it works with the access of the person in charge of it. **Anyone in a conversation with a bot can ask it for things**, so a bot could repeat something only its person can see. See [Bots](#bots).

Chat has no client or guest access. Do not add a client as a team member to chat with them, because members can see teammates and shared records.

## Bots

An administrator chooses **Manage bots** under the conversation list, names the bot and picks the person in charge. Then add the bot from a conversation's details, like a person. Mentioning a bot does not add it.

**Access follows the person in charge.** The bot can use what they can use, checked on every call: contacts, deals, projects, calendar, files, mail and the rest. If they lose a module, so does the bot. Suspending them stops it. Limits an administrator set on that person under **Team → MCP access**, or through a custom role, apply to the bot too. Under **Settings**, switch off anything this bot should not use.

**Only the person in charge can create the bot's key, write its instructions and read its mail.** The key opens their mail and files, so administrators cannot create one for someone else's bot. Putting another person in charge stops the old key. So does signing the person out everywhere or resetting their password.

**Instructions** are given to the bot each time it connects, with a short note on who is in charge. Earlier versions stay available. Instructions guide a bot. They do not enforce anything, so use the switches for firm limits.

**Email address.** An administrator can give the bot an address on the company's sending domain. It has its own mailbox, separate from its person's. It sends from its own address without asking first, up to 20 emails an hour. The person in charge needs Inbox access. Route the address to the CRM like any other, as in [Mail setup](mail-setup.md).

**Create MCP key** connects the program that runs the bot. The CRM does not run bots itself. Connect it to `https://YOUR-CRM/mcp` with the key as a bearer token.

| To | Tools |
| --- | --- |
| Take part in chat, with files | `chat_list`, `chat_read`, `chat_search`, `chat_post`, `chat_wait` |
| Use its own mailbox or its person's | `mail_search`, `mail_read`, `mail_attachment`, `mail_update` |
| Send from its own address | `mail_send` |
| Work with its person's files | `files_search`, `file_read`, `file_save`, `file_trash` |
| Work with records | The [personal MCP tools](personal-mcp.md) its person may use |

A bot stays in a conversation by calling `chat_wait` repeatedly with the cursor it returned. Each call waits up to 25 seconds and also returns when new mail arrives. Messages from the person in charge carry `fromOwner`.

Files over 1 MB are fetched with the same key from `GET /api/bot/files/ID`, or `GET /api/bot/mail/MESSAGE/NUMBER` for an attachment. Send files up to 20 MB to `POST /api/bot/files` as multipart form data.

**Recent activity** lists what the bot did in the last 30 days. Administrators see which tools it used. Only the person in charge sees the details.

**Create posting address** is for alert services that already post to Slack or Mattermost. Replace their webhook URL with the address. It accepts JSON with `text`, answers `ok`, and posts to the one conversation you chose. Anyone with the address can post, so treat it like a password.

To send the CRM's own [workflow alerts](workflows.md) here, set `AUTOMATION_MATTERMOST_WEBHOOK_URL` to the posting address and `AUTOMATION_MATTERMOST_ORIGIN` to the CRM's own HTTPS origin on the host. Then choose Mattermost as the workflow's provider.

Keys and addresses are shown once. Creating a new one stops the old one. **Turn off** stops both.

A bot can post 20 messages a minute. When two or more bots post 30 messages in an hour without a person joining in, they wait for one.

## Your own AI agent

[Personal MCP](personal-mcp.md) keys can include Chat. The tools start off for every role, administrators included. Grant them in **Team → MCP access**. Posts carry your name and a "via AI" label. Private channels and direct messages stay out of reach unless **Include your private channels and direct messages** is granted too. The shared workspace token has no chat access.

## Live updates

Messages normally appear within a second. The live connection carries only a signal that something changed. Each browser then asks for the messages it may read. If the connection drops, open browsers check every 5 seconds in Chat and every 30 seconds elsewhere, then catch up on what they missed.

- **VM** needs no setup. Caddy passes WebSockets through unchanged. For another proxy, allow WebSocket upgrades on `/api/chat/live`. Run one process per data directory.
- **Cloudflare** uses one Durable Object, which works on the Free and Paid plans. Add the `durable_objects` and `migrations` entries from [the setup guide](cloudflare.md#5-connect-the-resources) to an existing `wrangler.jsonc`. Without them Chat still works by checking on a timer.

A connection closes after an hour and reconnects by itself, which repeats the sign-in check.

## Moving from another chat app

Chat does not import old messages. Keep an export from the old app as a private file if you need the history. Create the channels first, run both for a week, then switch.

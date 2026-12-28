# Files

**Files** works like a personal drive on top of your installation's existing storage: the R2 bucket on Cloudflare, or the storage directory on a VM. There is no separate file service.

## Views

- **My Drive** shows one folder at a time. Use the breadcrumb above the list to go back to a parent folder or to **My Drive**.
- **Recent** lists the 50 newest files you can open.
- **Starred** lists the files you starred.
- **Shared with me** lists files shared directly with you by another member.
- **Shared** shows team folders and files shared with everyone who has Files access.
- **Trash** holds your removed files for 30 days.

Switch between the list and grid layouts with the buttons beside the search box. The layout is remembered in this browser. **Sort files** orders the list by newest first or by name.

**Search in Files** looks across every folder by file name or type, and also matches folder names. Each result shows the folder it is in. Open the **More actions** menu and choose **Show file location** to jump to that folder. A workspace search result for a file opens Files in the folder that holds it and highlights the file.

## Preview a file

Select a video in the list or grid to play it in Files. The player has seek and fullscreen controls where supported. You can also preview audio, images and, in browsers with a built-in viewer, PDFs. On small screens, use **Open PDF in a new tab** or **Download**. If a preview is blank or your browser cannot play a format, choose **Download**. QuickTime MOV files are download-only. HTML and SVG files stay download-only. Documents and spreadsheets still open in their editors.

## Share with people

1. Upload as **Private** if only specific people should have access.
2. Choose the person-plus icon on your file or **More actions → Share**. Choose **Selected people**, find one or more teammates and select **Save access**.
3. Recipients can find the file in **Shared with me**. They can download it, organize it in their own Drive and save an edited Office copy. Only the owner can edit the original, see the recipient list, change access or remove the original. No email is sent.

Reopen sharing to remove a person, make the file private or grant team-wide access. These modes replace each other. Only active teammates with Files access can be selected. Removing Files access, disabling a member or changing their sign-in address clears their direct grants. Restoring access does not restore old grants. Revocation blocks future requests. Existing downloads and saved copies remain with their recipients.

For integrations, the owner reads `GET /api/files/<id>/sharing` and posts the returned `revision`, a boolean `team` and an array of member `ids` to the same path. An empty array with `team: false` makes the file private. Use an empty array for team-wide visibility too. A 409 means the selection needs reviewing again. A catalog entry with `limited: true` has individual grants.

## Share with a public link

Choose **Copy link** on a file you own in the list, grid or preview. The first time, choose 7, 30 or 90 days or no expiry and confirm **Create link**. Next time you get the same address, even after reloading. If your browser blocks clipboard access, use the copy button beside the address or select the text. You can also manage the link under **Share**.

Older links still work. If Files cannot show the address, paste the original under **Existing public link** and choose **Save existing link**. Files verifies the address and keeps its expiry. If you lost it, **Replace link** asks for confirmation before invalidating the original. Anyone using the previous link will need the new address.

Anyone who has the address can open the file without signing in. Images, audio and video play on the page, and every file has a download button. Other types, including HTML, SVG and PDF, only download. Search engines are asked not to index the page. The link always serves the current version of the file.

- Each file has at most one link. **Replace link** creates a new address and ends the old one.
- **Turn off link** ends it at once. So does moving the file to Trash. Restoring the file does not bring the link back.
- A link also ends when its owner is removed, disabled, loses Files access or changes sign-in address. Restoring access does not restore it.
- Public links are separate from teammate and team access. Changing one does not change the other.
- Copies people already downloaded stay with them.

Links use `PUBLIC_URL`. If a login gateway such as Cloudflare Access protects the CRM, let `/share/*` through for outside visitors. The CRM does not count views.

The server checks the public token against a digest and stores an encrypted copy of the token for the owner. It uses the existing credentials key and binds the encrypted value to the file and digest. Even a teammate who can download the file cannot retrieve its public address from Files.

For integrations, use the owner session at `/api/files/<id>/link`.

- `GET` returns `{link:null}` or active link metadata with a `version` and, when recoverable, a top-level `url`.
- `POST {"days":30}` creates a link only if none is active. Use 7, 30, 90 or `null`. Include the current `version` to explicitly replace an active link.
- `POST {"restoreUrl":"…","version":"…"}` saves a verified address without rotating it.
- `DELETE ?version=…` ends that version. A 409 means to reload and review the current link before retrying.

## Personal and team folders

**My Drive** folders and stars organize your personal view. **Shared** has a separate folder structure that everyone with Files access can browse. Moving a file keeps its access unchanged.

- A private file stays visible only to its owner. Putting it in a folder does not share it.
- A team-shared file stays visible to everyone with Files access. Each person can place it in their own folders and star it without affecting anyone else.
- In **Shared**, admins and managers can create and manage folders and move any shared file. Members can move shared files they own. Choose **Upload shared files** to add new files directly to a team folder. Everyone with Files access can read each upload. To keep files private, upload in **My Drive** using **Private**.
- Mail attachments keep their original scoping. Files only arranges the files the server already lets you see.

## Organize

- **New folder** creates a folder inside the folder you are viewing.
- Open a folder's **More actions** menu to **Rename**, **Move to…** or **Delete folder**. A folder can be deleted only when it is empty. Deleting a folder never deletes files.
- Open a file's **More actions** menu and choose **Move to…** to pick a destination folder. You can also drag a file or folder onto a folder, a breadcrumb or **My Drive**.
- Select the star button to add or remove a file from **Starred**.

Folder names can be up to 100 characters. They cannot contain slashes or control characters, and two folders in the same place cannot share a name. Each person can have up to 5,000 folders nested up to 20 levels.

## Upload, download and remove

Choose **Upload files** or drop files anywhere in the Files work area, including the empty panel and file list. The highlight shows the destination and visibility. Drop on a folder or breadcrumb to upload directly there. Otherwise, uploads go into the folder you are viewing. **Trash** and **Shared with me** do not accept uploads. In **Shared**, everyone with Files access can see uploaded files. In Recent, Starred or search results, uploads go to the root folder. Uploads count toward your storage quota, including pending transfers. The live app automatically uses resumable uploads above 20 MiB. The browser-only sample and hosted demo keep their smaller storage limits. Choose **Private** or **Team shared** in **Upload as** before uploading.

For large uploads, leave Files open to see progress. The app retries temporary failures. After a reload or a longer disconnect, select the same unchanged file in the same browser, folder and sharing mode within 24 hours of the last part. Files uses a local fingerprint and upload ID to resume. Clearing site data prevents automatic matching. If a folder is removed before completion the upload stays in My Drive. **Cancel upload** stops the current transfer. The scheduled job reclaims abandoned uploads. This release supports up to 10,000 parts of up to 50 MiB each per file, subject to quota and available storage.

To register files already held in storage, use the [administrator adoption guide](file-adoption.md). Adopted objects stay in storage after removal, Trash expiry and permanent deletion.

Use the download button to save a copy. **Remove** moves your file to private Trash and immediately removes shared access. Files attached to sent or pending mail are protected.

Open **Trash** to download, restore or permanently delete an item. Restoring makes a file private, even when it was previously shared. Deleting forever also removes that file's previous versions. Trash and [version history](office.md) count toward your storage until purged or expired. The scheduled cleanup job removes expired objects. Install migration `0023_drive_history.sql` before updating the app and keep the scheduler enabled.

## Documents and spreadsheets

**New document**, **New spreadsheet** and saved document or sheet names open [full-page editors](office.md) in a separate tab. A new file starts in the current folder. Use the adjacent pencil button or a file’s **More actions → Open here** for the quick editor, which saves a new copy and closes.

Each saved file has a stable address.

- `#office/docx` and `#office/xlsx` start a new document or spreadsheet.
- `#office/docx/<fileId>` and `#office/xlsx/<fileId>` open an existing file.

See [Documents and spreadsheets](office.md) for the editors.

## Sample workspace

In the sample workspace, uploads, folders and stars are kept in the browser for the current page session. Reloading clears them. New-tab editor links are hidden there because a new tab starts a separate sample session.

## File and upload APIs

Use a signed-in member session with Files access. `GET /api/files` lists up to 250 visible files newest first. Follow a nonempty `more` ID with `?before=<id>`. The first page includes `usedBytes`. Use `?id=<id>` to get a single file's metadata. The workspace response contains a bounded preview. Use the Files endpoint for a complete inventory.

- For a small file, `POST /api/files` accepts the existing form up to 20 MiB.
- For multipart, `POST /api/files/uploads` with JSON `{"name":"video.mp4","type":"video/mp4","size":30000000,"shared":false}`. Store the returned `id`, `partSize`, `nextPart` and `expires`. The server reserves quota and binds the destination to the member. Up to 20 unfinished uploads per member are allowed.
- Send raw bytes sequentially with `PUT /api/files/uploads/<id>/<part>` starting at 1. Use exactly the returned part size except for the final remainder. Preserve Content-Length. No compression. Repeat a confirmed part safely. Read `GET /api/files/uploads/<id>` after a lost response and continue from `nextPart`.
- Finish with `POST /api/files/uploads/<id>/complete`. The upload ID becomes the file ID. Repeat after a lost response. Cancel unfinished transfers with `DELETE /api/files/uploads/<id>`. The service retains completion receipts for about 24 hours.
- Use `GET` or `HEAD /api/files/<id>` for downloads, with an optional single byte range.

## Folder metadata API

The page reads and writes folder metadata through the signed-in member's session. The default layout is private. Use `?space=team` for the shared layout, where file actions accept only already-shared file IDs and require `starred: false`.

Use `GET /api/drive?space=recovery` for your Trash or add `&file=<fileId>` for a file's version history. Trash returns up to 50 items per page, newest first. When `more` is true, request the next page using `&page=2`, then 3 and so on. Download by adding `&download=<receiptId>`. Post `{"action":"restore","id":"<receiptId>"}` or `{"action":"purge","id":"<receiptId>"}` to the recovery route. Each receipt works once for its owner.

`GET /api/drive` returns:

```json
{
  "folders": [{ "id": "…", "name": "Clients", "parentId": "" }],
  "items": [{ "fileId": "…", "folderId": "…", "starred": true }]
}
```

Root is the empty string for both `parentId` and `folderId`. A file with no item is in **My Drive** and not starred.

`POST /api/drive` accepts one action and returns the same listing:

| Body                                                    | Effect                                     |
| ------------------------------------------------------- | ------------------------------------------ |
| `{ "action": "create", "name", "parentId" }`            | Create a folder.                           |
| `{ "action": "folder", "id", "name", "parentId" }`      | Rename or move a folder.                   |
| `{ "action": "delete", "id" }`                          | Delete an empty folder.                    |
| `{ "action": "file", "fileId", "folderId", "starred" }` | Place a file in a folder and set its star. |

If the folder API is unavailable, Files still lists, uploads, downloads and removes files, and shows a notice that folders and stars are unavailable.

## Check locally

Run `npx vitest run worker/drive.test.ts` to check folder validation, moves, cycle protection, empty-folder deletion, search across folders, the Recent, Starred and Shared views, and editor link addresses.

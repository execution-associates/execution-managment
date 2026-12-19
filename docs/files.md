# Files

**Files** works like a personal drive on top of your installation's existing storage: the R2 bucket on Cloudflare, or the storage directory on a VM. There is no separate file service.

## Views

- **My Drive** shows one folder at a time. Use the breadcrumb above the list to go back to a parent folder or to **My Drive**.
- **Recent** lists the 50 newest files you can open.
- **Starred** lists the files you starred.
- **Shared** shows team folders and files shared with everyone who has Files access.
- **Trash** holds your removed files for 30 days.

Switch between the list and grid layouts with the buttons beside the search box. The layout is remembered in this browser. **Sort files** orders the list by newest first or by name.

**Search in Files** looks across every folder by file name or type, and also matches folder names. Each result shows the folder it is in. Open the **More actions** menu and choose **Show file location** to jump to that folder. A workspace search result for a file opens Files in the folder that holds it and highlights the file.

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

Folder names can be up to 100 characters. They cannot contain slashes or control characters, and two folders in the same place cannot share a name. Each person can have up to 500 folders nested up to 20 levels.

## Upload, download and remove

Choose **Upload files** or drop files onto the upload area. Uploads go into the folder you are viewing. In Recent, Starred or search results, uploads go to the root folder. Each file can be up to 20 MiB and counts toward your storage quota. Choose **Private** or **Team shared** in **Upload as** before uploading.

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

# Files

**Files** works like a personal drive on top of your installation's existing storage: the R2 bucket on Cloudflare, or the storage directory on a VM. There is no separate file service.

## Views

- **My Drive** shows one folder at a time. Use the breadcrumb above the list to go back to a parent folder or to **My Drive**.
- **Recent** lists the 50 newest files you can open.
- **Starred** lists the files you starred.
- **Shared** lists files uploaded as **Team shared**.

Switch between the list and grid layouts with the buttons beside the search box. The layout is remembered in this browser. **Sort files** orders the list by newest first or by name.

**Search in Files** looks across every folder by file name or type, and also matches folder names. Each result shows the folder it is in. Open the **More actions** menu and choose **Show file location** to jump to that folder. A workspace search result for a file opens Files in the folder that holds it and highlights the file.

## Folders and stars are personal

Folders and stars organize your own view. They never change who can open a file.

- A private file stays visible only to its owner. Putting it in a folder does not share it.
- A team-shared file stays visible to everyone with Files access. Each person can place it in their own folders and star it without affecting anyone else.
- Mail attachments keep their original scoping. Files only arranges the files the server already lets you see.

## Organize

- **New folder** creates a folder inside the folder you are viewing.
- Open a folder's **More actions** menu to **Rename**, **Move to…** or **Delete folder**. A folder can be deleted only when it is empty. Deleting a folder never deletes files.
- Open a file's **More actions** menu and choose **Move to…** to pick a destination folder. You can also drag a file or folder onto a folder, a breadcrumb or **My Drive**.
- Select the star button to add or remove a file from **Starred**.

Folder names can be up to 100 characters. They cannot contain slashes or control characters, and two folders in the same place cannot share a name. Each person can have up to 500 folders nested up to 20 levels.

## Upload, download and remove

Choose **Upload files** or drop files onto the upload area. Uploads go into the folder you are viewing. In Recent, Starred, Shared or search results, uploads go to **My Drive**. Each file can be up to 20 MiB and counts toward your storage quota. Choose **Private** or **Team shared** in **Upload as** before uploading.

Use the download button to save a copy. You can remove files you own. Removing a file frees its storage and removes it from every folder.

## Documents and spreadsheets

**New document**, **New spreadsheet** and saved document or sheet names open [full-page editors](office.md) in a separate tab. A new file starts in the current folder. Use the adjacent pencil button or a file’s **More actions → Open here** for the quick editor, which saves a new copy and closes.

Each saved file has a stable address.

- `#office/docx` and `#office/xlsx` start a new document or spreadsheet.
- `#office/docx/<fileId>` and `#office/xlsx/<fileId>` open an existing file.

See [Documents and spreadsheets](office.md) for the editors.

## Sample workspace

In the sample workspace, uploads, folders and stars are kept in the browser for the current page session. Reloading clears them. New-tab editor links are hidden there because a new tab starts a separate sample session.

## Folder metadata API

The page reads and writes folder metadata through the signed-in member's session. The metadata is private to that member.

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

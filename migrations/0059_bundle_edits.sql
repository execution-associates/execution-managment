CREATE TABLE bundle_edits(
 release_id TEXT NOT NULL,
 path TEXT NOT NULL,
 revision INTEGER NOT NULL,
 draft TEXT,
 published TEXT,
 etag TEXT,
 updated_by TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 html TEXT,
 PRIMARY KEY(release_id,path),
 FOREIGN KEY(release_id,path) REFERENCES site_assets(release_id,path),
 CHECK((html IS NULL)=(etag IS NULL) AND (html IS NULL)=(published IS NULL))
);

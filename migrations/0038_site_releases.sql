CREATE TABLE site_releases(
 id TEXT PRIMARY KEY,
 created TEXT NOT NULL,
 expected INTEGER NOT NULL,
 redirects TEXT NOT NULL,
 sealed INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE site_assets(
 release_id TEXT NOT NULL REFERENCES site_releases(id),
 path TEXT NOT NULL,
 object_id TEXT NOT NULL UNIQUE,
 size INTEGER NOT NULL,
 PRIMARY KEY(release_id,path)
);
CREATE TABLE site_channels(
 id INTEGER PRIMARY KEY CHECK(id=1),
 active TEXT REFERENCES site_releases(id),
 preview TEXT REFERENCES site_releases(id)
);
INSERT INTO site_channels(id) VALUES(1);

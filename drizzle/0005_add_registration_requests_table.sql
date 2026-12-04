CREATE TABLE registration_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  site_name TEXT NOT NULL,
  email_source TEXT NOT NULL,
  email TEXT NOT NULL,
  password TEXT NOT NULL,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);

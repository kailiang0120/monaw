-- A limit that applied to one reply, such as a local model without tools. Older replies have none.
ALTER TABLE messages ADD COLUMN notice TEXT NOT NULL DEFAULT '';
ALTER TABLE messages_archive ADD COLUMN notice TEXT NOT NULL DEFAULT '';

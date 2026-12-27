import type pg from "pg";

export const allowOlderEntriesWithoutLine = (db: pg.Client) =>
  db.query(
    "alter table public.posted_gift_entries drop constraint if exists posted_gift_entries_line_required",
  );

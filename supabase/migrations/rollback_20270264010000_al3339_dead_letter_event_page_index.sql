-- Rollback for 20270264010000_al3339_dead_letter_event_page_index.sql
-- Roll back 20270264020000 first: its parked work page reads this index.

DROP INDEX CONCURRENTLY IF EXISTS public.stripe_connect_events_dead_letter_page;

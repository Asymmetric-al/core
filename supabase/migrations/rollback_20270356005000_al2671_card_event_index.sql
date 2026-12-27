-- Rollback for 20270356005000_al2671_card_event_index.sql
-- Roll back 20270356010000 first: its card lookup reads this index.

DROP INDEX CONCURRENTLY IF EXISTS public.stripe_connect_events_card_updates;

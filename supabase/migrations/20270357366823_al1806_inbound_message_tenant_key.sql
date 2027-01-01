-- AL-1806 (REQ26-D25-R22): the key that lets another record name an arrived message together with its
-- organization. The primary key has no organization, and a foreign key between two tenant tables
-- carries it. The arrivals of 20270357366824 and the held mail of a Support address use it.
--
-- Alone in its file without a transaction, because a concurrent build commits by itself
-- (supabase/AGENTS.md, "Locks on large tables"). A run that failed runs again as it is: the drop
-- clears an index the failed build left. Mail arrives and is read while the index is built.
-- Down: rollback_20270357366823_al1806_inbound_message_tenant_key.sql
DROP INDEX CONCURRENTLY IF EXISTS public.email_inbound_messages_tenant_key;
CREATE UNIQUE INDEX CONCURRENTLY email_inbound_messages_tenant_key
  ON public.email_inbound_messages (tenant_id, id);

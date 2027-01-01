-- Rollback of 20270357366823_al1806_inbound_message_tenant_key.sql (AL-1806). Operator use only; the
-- migration runner never applies it. Run it after the down files of 20270357366824 and of every later
-- AL-1806 migration whose foreign keys need this index. PostgreSQL refuses it before that.
DROP INDEX CONCURRENTLY IF EXISTS public.email_inbound_messages_tenant_key;

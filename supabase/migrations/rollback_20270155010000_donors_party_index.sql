-- Rollback for 20270155010000_donors_party_index.sql
-- Remove the standalone index after undoing the constraint attachment.

DROP INDEX CONCURRENTLY IF EXISTS public.donors_tenant_id_party_id_key;

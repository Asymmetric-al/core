-- AL-570. Clear an interrupted build before retrying. The next migration attaches the key.
-- Down: rollback_20270357366608_al570_party_kind_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.parties_tenant_id_id_kind_key;
CREATE UNIQUE INDEX CONCURRENTLY parties_tenant_id_id_kind_key
  ON public.parties (tenant_id, id, party_kind);

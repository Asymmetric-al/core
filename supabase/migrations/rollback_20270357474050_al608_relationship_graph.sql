-- AL-608. Retire the reader without changing any source records.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';
DROP FUNCTION public.crm_relationship_list(uuid,uuid,text,text[],text,text,boolean,text,text,integer);
DROP FUNCTION private.crm_relationship_edges(uuid,uuid,integer,text,text,text);
DROP FUNCTION private.crm_support_edges(uuid,uuid,integer,text,text,text);
DROP FUNCTION private.crm_giving_hidden(uuid,uuid);
COMMIT;

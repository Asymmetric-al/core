-- Roll back only before collecting evidence. Otherwise retain both guards
-- and fix forward. Remove 20270357480460 first.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';
LOCK TABLE private.cms_media_site_uses IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM private.cms_media_site_uses) OR to_regclass('private.cms_media_release_answers') IS NOT NULL THEN
    RAISE EXCEPTION 'Keep recorded answers and their admission guards. Fix forward.';
  END IF;
END $$;
DROP FUNCTION public.read_cms_picture_uses(uuid,uuid,uuid[]),
  public.record_cms_picture_use(uuid,uuid,uuid,integer,text,date,text,text,text);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_cms_picture_uses(uuid,uuid,uuid[]),
  tenant_guard.record_cms_picture_use(uuid,uuid,uuid,integer,text,date,text,text,text);
RESET ROLE;
DROP FUNCTION private.append_cms_picture_use(tenant_guard.command_context,uuid,uuid,integer,text,date,text,text,text),
  private.cms_picture_decision(uuid,uuid,text,uuid);
DROP TABLE private.cms_media_site_uses;
DROP FUNCTION private.keep_picture_evidence();
COMMIT;

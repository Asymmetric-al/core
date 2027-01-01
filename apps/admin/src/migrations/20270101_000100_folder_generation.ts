import { sql } from "@payloadcms/db-postgres";

import type { MigrateDownArgs, MigrateUpArgs } from "@payloadcms/db-postgres";

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    SET LOCAL lock_timeout = '5s';
    ALTER TABLE cms.library_folder_audit ADD COLUMN position bigint;
    CREATE SEQUENCE cms.library_folder_position OWNED BY cms.library_folder_audit.position;
    REVOKE ALL ON SEQUENCE cms.library_folder_position FROM PUBLIC, anon, authenticated, service_role, cms_runtime;
    GRANT USAGE ON SEQUENCE cms.library_folder_position TO cms_runtime;
    ALTER TABLE cms.library_folder_audit ALTER COLUMN position SET DEFAULT nextval('cms.library_folder_position');
    CREATE UNIQUE INDEX library_folder_latest ON cms.library_folder_audit (tenant, site_id, locale, position DESC) WHERE position IS NOT NULL;
  `);
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    SET LOCAL lock_timeout = '5s';
    LOCK TABLE cms.library_folder_audit IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
      IF EXISTS (SELECT FROM cms.library_folder_audit WHERE position IS NOT NULL) THEN
        RAISE EXCEPTION 'Folder changes have a recorded order. Keep it and correct forward.';
      END IF;
    END $$;
    ALTER TABLE cms.library_folder_audit DROP COLUMN position;
  `);
}

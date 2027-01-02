import { sql } from "@payloadcms/db-postgres";

import type { MigrateDownArgs, MigrateUpArgs } from "@payloadcms/db-postgres";

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    SET LOCAL lock_timeout = '5s';
    ALTER TABLE cms.library_folder_audit
      ADD COLUMN app_profile integer,
      ADD CONSTRAINT library_folder_audit_app_profile_check CHECK (app_profile > 0);
    ALTER TABLE cms.publish_capacity_audit
      DROP CONSTRAINT publish_capacity_audit_phase_check,
      ADD CONSTRAINT publish_capacity_audit_phase_check
        CHECK (phase IN ('started', 'intent', 'published', 'replay', 'refused', 'unknown', 'history_cleaned'));
  `);
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    SET LOCAL lock_timeout = '5s';
    LOCK TABLE cms.library_folder_audit, cms.publish_capacity_audit IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
      IF EXISTS (SELECT FROM cms.library_folder_audit WHERE app_profile IS NOT NULL)
        OR EXISTS (SELECT FROM cms.publish_capacity_audit WHERE phase = 'history_cleaned') THEN
        RAISE EXCEPTION 'Operations have recorded their version. Keep it and correct forward.';
      END IF;
    END $$;
    ALTER TABLE cms.library_folder_audit DROP COLUMN app_profile;
    ALTER TABLE cms.publish_capacity_audit
      DROP CONSTRAINT publish_capacity_audit_phase_check,
      ADD CONSTRAINT publish_capacity_audit_phase_check
        CHECK (phase IN ('started', 'intent', 'published', 'replay', 'refused', 'unknown'));
  `);
}

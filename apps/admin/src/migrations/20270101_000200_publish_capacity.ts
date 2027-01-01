import { sql } from "@payloadcms/db-postgres";

import type { MigrateDownArgs, MigrateUpArgs } from "@payloadcms/db-postgres";

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    SET LOCAL lock_timeout = '5s';
    CREATE TABLE cms.publish_capacity_audit (
      tenant text NOT NULL CHECK (tenant ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
      site_id uuid NOT NULL,
      actor uuid NOT NULL,
      attempt uuid NOT NULL,
      request_key uuid,
      page_id uuid,
      navigation_id uuid,
      intent_id uuid,
      phase text NOT NULL CHECK (phase IN ('started', 'intent', 'published', 'replay', 'refused', 'unknown')),
      recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      build text CHECK (build ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'),
      app_profile integer NOT NULL CHECK (app_profile > 0),
      database_profile smallint CHECK (database_profile > 0),
      PRIMARY KEY (tenant, site_id, attempt, phase),
      CHECK (page_id IS NOT NULL OR navigation_id IS NOT NULL),
      CHECK (phase NOT IN ('intent', 'published', 'replay') OR intent_id IS NOT NULL)
    );
    CREATE INDEX publish_capacity_intent ON cms.publish_capacity_audit (tenant, site_id, intent_id) WHERE intent_id IS NOT NULL;
    CREATE INDEX publish_capacity_request ON cms.publish_capacity_audit (tenant, site_id, request_key) WHERE request_key IS NOT NULL;
    REVOKE ALL ON cms.publish_capacity_audit FROM PUBLIC, anon, authenticated, service_role, cms_runtime;
    GRANT INSERT ON cms.publish_capacity_audit TO cms_runtime;
  `);
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    SET LOCAL lock_timeout = '5s';
    LOCK TABLE cms.publish_capacity_audit IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
      IF EXISTS (SELECT FROM cms.publish_capacity_audit) THEN
        RAISE EXCEPTION 'Keep the recorded publication evidence and correct forward.';
      END IF;
    END $$;
    DROP TABLE cms.publish_capacity_audit;
  `);
}

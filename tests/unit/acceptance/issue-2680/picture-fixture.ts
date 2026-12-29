import type { Client } from "pg";
import { lit } from "./harness";

export function confirmPicture(tenant: string, site: string, asset: string) {
  return `select public.record_cms_picture_use(${lit(tenant)},${lit(site)},${lit(asset)},0,'own',null,'no','confirm',null) as res`;
}

export async function removePictureEvidence(db: Client, tenants: string[]) {
  await db.query("begin");

  try {
    await db.query("set local session_replication_role = replica");
    await db.query(
      "delete from private.cms_media_release_answers where tenant_id=any($1::uuid[])",
      [tenants],
    );
    await db.query(
      "delete from private.cms_media_site_uses where tenant_id=any($1::uuid[])",
      [tenants],
    );
    await db.query("commit");
  } finally {
    await db.query("rollback");
  }
}

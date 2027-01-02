import { randomUUID } from "node:crypto";

import type pg from "pg";

import { clearanceCalls, text } from "./harness";
import type { ClearanceIds } from "./harness";
import {
  readBoolean,
  readColumn,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import type { Caller } from "../issue-2678/harness";

export const PHOTO_MIGRATION_SUFFIX = "_al2687_restricted_real_photo.sql";

export function photoCalls(db: pg.Client, id: ClearanceIds) {
  const calls = clearanceCalls(db, id);
  const { ask, must } = calls;

  const startCall = (party: string, size = 1200, type = "image/jpeg") =>
    `start_worker_real_photo_upload('${id.TA}', '${party}', ${size}, ${text(type)})`;

  const setCall = (
    party: string,
    asset: string | null,
    reason = "New passport photo",
  ) =>
    `set_worker_real_photo('${id.TA}', '${party}', ${text(asset)}, ${text(reason)})`;

  const publish = async (asset: string) => {
    await db.query(
      `update public.media_assets
          set status = 'ready', mime_type = 'image/webp', byte_size = 900, width = 10, height = 10,
              content_hash = md5(id::text) || md5(id::text),
              variants = '{"w960": {"key": "fixture"}, "w320": {"key": "fixture"}}',
              master_key = tenant_id || '/' || md5(id::text) || md5(id::text)
        where id = $1`,
      [asset],
    );
  };

  const uploaded = async (who: Caller, party: string) => {
    const asset = readText(await must(who, startCall(party)));
    await publish(asset);

    return asset;
  };

  const attached = async (who: Caller, party: string) => {
    const asset = await uploaded(who, party);
    await must(who, setCall(party, asset));

    return asset;
  };

  const plainAsset = async () => {
    const asset = randomUUID();
    await db.query(
      `insert into public.media_assets (id, tenant_id, status, declared_byte_size, declared_mime_type, created_by)
       values ($1, $2, 'uploading', 1200, 'image/jpeg', $3)`,
      [asset, id.TA, id.US],
    );
    await publish(asset);

    return asset;
  };

  const admit = async (
    who: Caller,
    asset: string,
    variant: string | null = null,
  ) => {
    const result = await ask(
      who,
      `admit_worker_restricted_photo('${asset}', ${text(variant)})`,
    );

    if (result.code !== null) {
      throw new Error(`admit: ${result.code} ${result.message}`);
    }

    return readBoolean(readColumn(result.rows[0], "r"));
  };

  const viewerOf = async (who: Caller, asset: string) => {
    const found = await calls.keep(
      "authenticated",
      { ...who, headers: {} },
      `select tenant_id, reviewer_assignment_id from public.resolve_signed_in_media_tenant('${asset}')`,
    );

    if (found.code !== null) {
      throw new Error(`tenant: ${found.code} ${found.message}`);
    }

    return found.rows;
  };

  const photoReads = async () =>
    readRows(
      (
        await db.query(
          `select sensitivity_category, actor_user_id, membership_id, record_ref, action,
                  access_basis, grant_id, origin
             from private.sensitive_read_audit
            where tenant_id = $1 and origin = 'media_real_photo' order by read_at, id`,
          [id.TA],
        )
      ).rows,
    );

  return {
    ...calls,
    startCall,
    setCall,
    publish,
    uploaded,
    attached,
    plainAsset,
    admit,
    viewerOf,
    photoReads,
  };
}

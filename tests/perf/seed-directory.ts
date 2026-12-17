import { createHash, randomUUID } from "node:crypto";

import sharp from "sharp";

import { directoryBody, directoryPath } from "./directory";
import { isLoopbackDatabaseUrl } from "../../packages/env/src/database-url.mjs";
import {
  createGivingWorld,
  journeyAccounts,
} from "../e2e/helpers/guest-giving";
import {
  SEED_WORKER_PAGES,
  seedReleaseWorld,
} from "../e2e/helpers/public-release";
import { insertRelease } from "../unit/acceptance/issue-2680/public-admission-fixture";

import type pg from "pg";

export async function seedDirectory(db: pg.Client) {
  const storage = new URL(
    "/storage/v1/object/cms-media/",
    process.env.NEXT_PUBLIC_SUPABASE_URL,
  );

  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (
    !key ||
    storage.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(storage.hostname) ||
    !isLoopbackDatabaseUrl(process.env.PUBLIC_RELEASE_E2E_DB_URL)
  ) {
    throw new Error("The fixture requires a local release stack.");
  }

  const marker = await db.query<{ kind: string | null }>(
    "SELECT platform.environment_kind() AS kind",
  );

  if (marker.rows[0]?.kind !== "disposable") {
    throw new Error("The fixture requires a disposable database.");
  }

  const giving = await createGivingWorld(db, journeyAccounts());
  const world = await seedReleaseWorld(db, giving);
  const assets = [];

  for (let i = 0; i < SEED_WORKER_PAGES; i++) {
    const asset = randomUUID();
    const objectKey = `${world.tenant}/${asset}/w960.png`;
    const width = 960;
    const height = 540;

    const png = await sharp({
      create: {
        width,
        height,
        channels: 3,
        background: { r: 30, g: 60 + i, b: 100 },
      },
    })
      .png()
      .toBuffer();

    const response = await fetch(new URL(objectKey, storage), {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        "Content-Type": "image/png",
      },
      body: new Uint8Array(png),
    });

    await response.arrayBuffer();

    if (response.status !== 200) {
      throw new Error(`Fixture upload returned ${response.status}.`);
    }

    const variants = {
      w960: {
        key: objectKey,
        width,
        height,
        byte_size: png.length,
        mime_type: "image/png",
      },
    };

    await db.query(
      `INSERT INTO public.media_assets
        (id,tenant_id,status,declared_byte_size,declared_mime_type,mime_type,content_hash,master_key,byte_size,width,height,variants,created_by)
       VALUES ($1,$2,'ready',$3,'image/png','image/png',$4,$5,$3,$6,$7,$8::jsonb,$9)`,
      [
        asset,
        world.tenant,
        png.length,
        createHash("sha256").update(png).digest("hex"),
        objectKey,
        width,
        height,
        JSON.stringify(variants),
        world.user,
      ],
    );
    assets.push(asset);
  }

  const release = await insertRelease(db, world, {
    tenant: world.tenant,
    site: world.site,
    path: directoryPath,
    kind: "page",
    body: directoryBody(assets),
  });

  await db.query(
    `INSERT INTO public.media_uses(tenant_id,asset_id,release_id,created_by)
     SELECT $1, asset_id, $3, $4 FROM unnest($2::uuid[]) AS asset_id`,
    [world.tenant, assets, release, world.user],
  );

  return world;
}

import type { Client } from "pg";

import { readRow } from "../issue-2681/postgres-result";
import { ledgerKit } from "../issue-2681/void-order-line-names-harness";
import { role } from "../issue-2681/wp8a-rest2a-harness";
import type { Side } from "../issue-2681/wp8a-rest2a-harness";

const DISPOSABLE = "disposable";

async function named(
  db: Client,
  side: Side,
  names: { organization: string; purpose: string; taxId: string },
) {
  await role(db, null);
  await db.query("update public.tenants set name=$2 where id=$1", [
    side.tenant,
    names.organization,
  ]);
  await db.query(
    "update public.legal_entities set name=$2, legal_name=$2, tax_id=$3 where id=$1",
    [side.entity, names.organization, names.taxId],
  );
  await db.query("update public.funds set name=$2 where id=$1", [
    side.fund,
    names.purpose,
  ]);
}

export async function sampleOrganization(db: Client) {
  await role(db, null);

  const { kind } = readRow(
    (await db.query("select platform.environment_kind() as kind")).rows[0],
  );

  if (kind !== DISPOSABLE) {
    throw new Error(
      `The sample organization loads only into a database marked disposable, and this one is marked ${String(kind)}`,
    );
  }

  const kit = ledgerKit(db);
  const { A, B, admin, other, adminB } = await kit.world();
  await named(db, A, {
    organization: "Harbor Light Missions",
    purpose: "Spring banquet",
    taxId: "99-0011223",
  });
  await named(db, B, {
    organization: "Lakeside Relief",
    purpose: "Clean water",
    taxId: "99-0044556",
  });
  await kit.directCorrections(admin);
  await kit.directCorrections(adminB);

  return {
    kit,
    ours: A,
    finance: admin,
    secondFinance: other,
    neighbour: B,
    neighbourFinance: adminB,
  };
}

export type SampleOrganization = Awaited<ReturnType<typeof sampleOrganization>>;

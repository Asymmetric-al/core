import { expect } from "vitest";

import type pg from "pg";

export async function expectSecondDonorRefused(
  db: pg.Client,
  tenant: string,
  party: string,
) {
  await db.query("SAVEPOINT second_donor");

  try {
    await expect(
      db.query(
        "INSERT INTO public.donors (tenant_id, party_id, name) VALUES ($1, $2, 'Second donor')",
        [tenant, party],
      ),
    ).rejects.toMatchObject({
      code: "23505",
      constraint: "donors_tenant_id_party_id_key",
    });
  } finally {
    await db.query("ROLLBACK TO SAVEPOINT second_donor");
    await db.query("RELEASE SAVEPOINT second_donor");
  }
}

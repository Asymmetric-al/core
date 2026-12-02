import { randomUUID } from "node:crypto";
import type pg from "pg";

export async function createProviderSession(
  admin: pg.Client,
  userId: string,
  proofTenant?: string,
): Promise<string> {
  const session = randomUUID();
  await admin.query(
    "insert into auth.sessions(id,user_id,created_at) values($1,$2,clock_timestamp())",
    [session, userId],
  );
  if (proofTenant) {
    const proof = await admin.query<{ recorded: boolean }>(
      "select public.record_staff_proof($1,$2,$3,'password') as recorded",
      [userId, session, proofTenant],
    );
    if (!proof.rows[0]?.recorded)
      throw Error("Could not prepare the proved staff session");
  }
  return session;
}

import { readRowId } from "./postgres-result";
import { randomUUID } from "node:crypto";

import type pg from "pg";

type LinkKind =
  | "recovery"
  | "registration"
  | "account_claim"
  | "address_change_current"
  | "address_change_new";

type StoredLink = { id: string; selector: string };

export async function storedMailLink(
  db: pg.Client,
  tenant: string,
  user: string,
  email: string,
  kind: LinkKind,
): Promise<StoredLink> {
  const result = await db.query<StoredLink>(
    `INSERT INTO public.protected_action_links
       (tenant_id,kind,surface,host,name_generation,recipient_user_id,recipient_email_normalized,
        recipient_epoch,selector,verifier_digest_version,verifier_digest,expires_at,status)
     VALUES ($1,$2,CASE WHEN $2='account_claim' THEN 'donor_account' ELSE 'staff' END,'example.test',0,$3,$4,0,$5,1,decode(repeat('00',32),'hex'),now()+interval '15 minutes','issued')
     RETURNING id,selector`,
    [
      tenant,
      kind,
      user,
      email,
      randomUUID().replaceAll("-", "") +
        randomUUID().replaceAll("-", "").slice(0, 11),
    ],
  );

  const [link] = result.rows;

  if (link === undefined) {
    throw new Error("Expected a stored mail link with id and selector");
  }

  return link;
}

export async function storedMailInvitation(
  db: pg.Client,
  tenant: string,
  issuer: string,
  email: string,
): Promise<StoredLink> {
  const result = await db.query<StoredLink>(
    `INSERT INTO public.membership_invitations
       (tenant_id,email,role,purpose,delivery_mode,selector,verifier_digest,invited_by,reason,expires_at)
     VALUES ($1,$2,'missionary','member_invite','email',$3,decode(repeat('00',32),'hex'),$4,'test',now()+interval '1 day')
     RETURNING id,selector`,
    [tenant, email, randomUUID().replaceAll("-", ""), issuer],
  );

  const [link] = result.rows;

  if (link === undefined) {
    throw new Error("Expected a stored mail link with id and selector");
  }

  return link;
}

export async function storedMailChange(
  db: pg.Client,
  tenant: string,
  user: string,
  oldEmail: string,
  newEmail: string,
) {
  const current = await storedMailLink(
    db,
    tenant,
    user,
    oldEmail,
    "address_change_current",
  );

  const fresh = await storedMailLink(
    db,
    tenant,
    user,
    newEmail,
    "address_change_new",
  );

  const result = await db.query<{ id: string }>(
    `INSERT INTO private.login_address_changes
       (tenant_id,user_id,current_email_normalized,new_email_normalized,recipient_epoch,current_link_id,new_link_id,
        current_recorded_at,new_recorded_at,recorded_at,finished_at,status)
     VALUES ($1,$2,$3,$4,0,$5,$6,now(),now(),now(),now(),'applied') RETURNING id`,
    [tenant, user, oldEmail, newEmail, current.id, fresh.id],
  );

  const landed = await db.query(
    "UPDATE public.protected_action_links SET status='landed' WHERE id=ANY($1::uuid[]) RETURNING id",
    [[current.id, fresh.id]],
  );

  if (landed.rowCount !== 2) {
    throw new Error("Address-change fixture did not finish both links");
  }

  return { id: readRowId(result.rows[0]), current, fresh };
}

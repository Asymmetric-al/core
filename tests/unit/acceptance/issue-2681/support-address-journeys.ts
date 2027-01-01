import type { Client } from "pg";

import type { SupportAddressSetup } from "../../../../packages/api/src/admin/support-hub/address-setup-answers";
import { readRows, readText } from "../../../fixtures/pg-results";
import type { addressSetups } from "./support-address-harness";
import type { addressMail, Arrival } from "./support-address-mail-harness";
import type { AddressOwners } from "./support-address-owners";
import type { Desk, supportDesks } from "./support-desk-harness";

type Place = {
  owners: AddressOwners;
  desk: Desk;
  bare: string;
  domain: string;
};

type Parts = {
  desks: ReturnType<typeof supportDesks>;
  setups: ReturnType<typeof addressSetups>;
  mail: ReturnType<typeof addressMail>;
};

export const OUTSIDE = "care@church.example";

export function addressJourneys(
  db: Client,
  { desks, setups, mail }: Parts,
  place: () => Place,
) {
  const { save, register, activate } = setups;

  async function receives(
    inbox = place().bare,
    address = `care@${place().domain}`,
  ) {
    const { admin } = place().desk;

    return await register(
      admin,
      await save(admin, {
        path: "new",
        inboxId: inbox,
        publicAddress: address,
      }),
    );
  }

  async function forwards(inbox = place().bare, address = OUTSIDE) {
    const { owners, desk } = place();
    await owners.mailbox(desk.tenant, address);

    return await register(
      desk.admin,
      await save(desk.admin, {
        path: "existing",
        inboxId: inbox,
        publicAddress: address,
        mailService: "google",
      }),
    );
  }

  async function readied(setup: SupportAddressSetup) {
    const { owners, desk } = place();
    await desks.covers(desk.ana, { ...desk, inbox: readText(setup.inboxId) });
    await db.query(
      `INSERT INTO public.tenant_email_settings (tenant_id, is_connected, default_from_email, default_from_name)
       VALUES ($1, true, 'office@harbor.example', 'Harbor Mission') ON CONFLICT (tenant_id) DO NOTHING`,
      [desk.tenant],
    );

    return await owners.routeProof(desk.tenant, setup);
  }

  async function goesLive(setup: SupportAddressSetup) {
    await readied(setup);

    return await activate(place().desk.admin, setup);
  }

  async function waits(arrival: Arrival) {
    const id = await mail.arrives(arrival);
    await mail.route(id);

    return id;
  }

  async function keptOf(id: string) {
    const { rows } = await db.query(
      `SELECT state, reason, setup_id AS setup, receiving_address AS address
         FROM private.support_address_mail WHERE inbound_email_id = $1`,
      [id],
    );

    return readRows(rows);
  }

  return { receives, forwards, readied, goesLive, waits, keptOf };
}

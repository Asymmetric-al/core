import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

import { addPerson, mergeInto } from "../issue-2569/live-people";
import { ADMIN_URL } from "../issue-2678/harness";
import { migrated } from "../issue-570/harness";
import {
  changeStored,
  createImported,
  runningImport,
  STAGED,
} from "../issue-620/harness";
import {
  anchor,
  due,
  filed,
  mergeParty,
  organization,
  person,
  scan,
  share,
} from "./harness";

const email = "ana1@example.org";

describe.skipIf(!ADMIN_URL)("AL-513 durable mailbox decisions", () => {
  const { db, rollback } = migrated();

  it("records the parties reviewed by the actual import", () =>
    rollback(async () => {
      const running = await runningImport(db, 1);
      const { A } = running.world;
      const holder = await addPerson(db, A, { name: "Mary Reyes", email });
      await changeStored(
        db,
        `update ${STAGED} set reason_code = 'first_name_differs', decision = 'add_as_new', fitted_record_ids = $2
          where import_id = $1`,
        [running.id, [holder]],
      );
      await expect(
        createImported(db, running, { separateFrom: [holder] }),
      ).resolves.toMatchObject({ data: { leftOut: ["email"] } });
      await expect(
        db.query(
          "select separate_from from public.crm_shared_mailboxes where tenant_id=$1",
          [A],
        ),
      ).resolves.toMatchObject({ rows: [{ separate_from: [holder] }] });
    }));

  it("ignores supplied IDs and records all three decisions in one organization", () =>
    rollback(async () => {
      const tenant = await organization(db);
      const a = await addPerson(db, tenant, { ...person, email });
      const b = await addPerson(db, tenant, person);
      const c = await addPerson(db, tenant, person);

      const foreign = await addPerson(db, await organization(db), {
        ...person,
        email,
      });

      await share(db, tenant, b, email);
      await expect(
        db.query(
          `insert into public.crm_shared_mailboxes(tenant_id,party_id,email_normalized,identity,separate_from)
         values($1,$2,$3,$4,$5) returning separate_from`,
          [tenant, c, email, randomUUID(), [foreign, c]],
        ),
      ).resolves.toMatchObject({ rows: [{ separate_from: [a, b].sort() }] });
      await due(db);
      await expect(scan(db, await anchor(db, tenant))).resolves.toEqual(
        filed(),
      );
    }));

  it.each([
    "changes",
    "removed",
    "reassigned",
    "holder merged",
    "party pointers",
    "sharer merged",
    "holder first",
    "sharer first",
  ])(
    "keeps a separation after the address or survivors change (%s)",
    (action) =>
      rollback(async () => {
        const tenant = await organization(db);
        const holder = await addPerson(db, tenant, { ...person, email });
        const sharer = await addPerson(db, tenant, person);
        await share(db, tenant, sharer, email);
        await db.query("update public.donors set email=$2 where party_id=$1", [
          holder,
          action === "changes" ? "new@example.org" : null,
        ]);

        if (action === "party pointers") {
          await mergeParty(
            db,
            tenant,
            holder,
            await addPerson(db, tenant, person),
          );
          await mergeParty(
            db,
            tenant,
            sharer,
            await addPerson(db, tenant, person),
          );
        }

        if (action === "reassigned") {
          await addPerson(db, tenant, { name: person.name, email });
        }

        if (action === "holder first" || action === "holder merged") {
          await mergeInto(
            db,
            tenant,
            holder,
            await addPerson(db, tenant, person),
          );
        }

        if (
          action === "sharer first" ||
          action === "holder first" ||
          action === "sharer merged"
        ) {
          await mergeInto(
            db,
            tenant,
            sharer,
            await addPerson(db, tenant, person),
          );
        }

        if (action === "sharer first") {
          await mergeInto(
            db,
            tenant,
            holder,
            await addPerson(db, tenant, person),
          );
        }

        await due(db);
        await expect(scan(db, await anchor(db, tenant))).resolves.toEqual(
          filed(action === "reassigned" ? 1 : 0),
        );
      }),
  );
});

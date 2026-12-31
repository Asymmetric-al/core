import type { JsonObject } from "@asym/database/types";
import type { Client as Database } from "pg";

import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import {
  currentGrantVersion,
  adding,
  ending,
  missionary,
  peopleOrg,
  supportAssignment,
  withdrawing,
} from "../issue-1133/people-harness";
import type { Missionary } from "../issue-1133/people-harness";
import { withTwoSessions } from "../issue-1133/support-assignment-harness";
import type { Org } from "../issue-1133/support-assignment-harness";
import { committed } from "../issue-1144/support-sources-harness";
import {
  dayIn,
  reviewerFor,
  setZone,
  turningOn,
} from "../issue-1184/expense-program-harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { role, staff } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";

const ZONE = "America/New_York";

export type SupportRoles = Awaited<ReturnType<typeof supportRoles>>;

export async function savePerson(
  db: Database,
  who: FieldAccountCaller,
  body: JsonObject,
) {
  const saved = await fieldAccountsFor(db, who).service.saveSupportPerson(body);

  if (saved.outcome !== "applied") {
    throw new Error(saved.outcome);
  }

  return saved;
}

export async function withdrawAccess(
  db: Database,
  who: FieldAccountCaller,
  supportAssignmentId: string,
  login: FieldAccountCaller,
) {
  return await savePerson(
    db,
    who,
    withdrawing(
      supportAssignmentId,
      login.assignment,
      await currentGrantVersion(db, supportAssignmentId, login.assignment),
    ),
  );
}

export async function endAssociation(
  db: Database,
  who: FieldAccountCaller,
  supportAssignmentId: string,
  party: string,
) {
  const listed = await fieldAccountsFor(db, who).service.listSupportPeople({
    supportAssignmentId,
  });

  const association =
    listed.outcome === "found"
      ? listed.page.people.find(({ personId }) => personId === party)
          ?.associations[0]
      : undefined;

  if (!association) {
    throw new Error("association_not_listed");
  }

  return await savePerson(
    db,
    who,
    ending(supportAssignmentId, association.participantId),
  );
}

export async function nameReviewer(
  db: Database,
  org: Parameters<typeof turningOn>[0] & { finance: FieldAccountCaller },
  expectedVersion = 0,
) {
  const saved = await fieldAccountsFor(
    db,
    org.finance,
  ).service.saveExpenseProgram(
    turningOn(org, await dayIn(db, ZONE), { expectedVersion }),
  );

  if (saved.outcome !== "applied") {
    throw new Error(saved.outcome);
  }
}

export async function loseFinanceRole(db: Database, who: FieldAccountCaller) {
  await role(db, null);
  await db.query(
    "UPDATE authz.memberships SET staff_role = 'mobilizer' WHERE id = $1",
    [who.assignment],
  );
}

export async function supportRoles(db: Database) {
  const org = await peopleOrg(db);
  await setZone(db, org.entity, ZONE);
  const reviewer = await reviewerFor(db, org);
  await nameReviewer(db, { ...org, reviewer });
  const reader = await missionary(db, org);
  const spouse = await missionary(db, org);
  const teammate = await missionary(db, org);
  const former = await missionary(db, org);

  await savePerson(db, org.finance, adding(org.x, reader.worker));
  await savePerson(
    db,
    org.finance,
    adding(org.x, spouse.worker, { giveAccess: false }),
  );
  await savePerson(db, org.finance, adding(org.y, teammate.worker));
  await savePerson(db, org.finance, adding(org.x, former.worker));
  await withdrawAccess(db, org.finance, org.x, former);
  await endAssociation(db, org.finance, org.x, former.party);

  return { ...org, reviewer, reader, spouse, teammate, former };
}

export async function withPeopleSessions(
  db: Database,
  run: (
    org: Org & {
      x: string;
      who: Missionary;
      newcomer: Missionary;
      administrator: Staff;
    },
    sessions: { s1: Database; s2: Database; pid: number },
  ) => Promise<void>,
) {
  const users: string[] = [];

  try {
    await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
      const people = await committed(db, async () => {
        const x = await supportAssignment(db, org, "Assignment X");
        const who = await missionary(db, org);
        const newcomer = await missionary(db, org);
        const administrator = await staff(db, org, "admin");
        users.push(who.user, newcomer.user, administrator.user);
        await savePerson(db, org.finance, adding(x, who.worker));

        return { x, who, newcomer, administrator };
      });

      await run({ ...org, ...people }, { s1, s2, pid });
    });
  } finally {
    await removeTenantsAndLogins(db, { tenants: [], users });
  }
}

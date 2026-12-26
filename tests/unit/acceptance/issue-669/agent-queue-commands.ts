import type pg from "pg";

import { readRow, readText } from "../issue-2681/postgres-result";
import {
  asCaller,
  outcomeOf,
  uniqueEmail,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Attempt, Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  login,
  setScope,
} from "../issue-3581/assignment-legal-entities-harness";
import { one } from "./nhi-harness";

export type Work<T> = (db: pg.Client) => Promise<T>;

export type People = { tenant: string; anna: Staff; ben: Staff };

export type QueuedCommand = {
  name: string;
  prepare: (db: pg.Client, people: People) => Promise<Work<Attempt>>;
};

const asBen =
  ({ ben }: People, sql: string, values: readonly unknown[]): Work<Attempt> =>
  (db) =>
    asCaller(db, ben, sql, [ben.tenant, ...values]);

const invited = async (db: pg.Client, people: People, email: string) =>
  readRow(
    outcomeOf(
      await asBen(
        people,
        "SELECT public.invite_member($1, $2, 'staff', 'finance', false, 'Joins the team') AS r",
        [email],
      )(db),
    ),
  );

const scope = (people: People, granted: boolean): Work<Attempt> => {
  const { anna, ben } = people;

  return (db) =>
    setScope(db, ben, {
      membership: anna.assignment,
      scope: "all_legal_entities",
      granted,
    });
};

export const REVOKE: QueuedCommand = {
  name: "revoke_membership",
  prepare: async (_db, people) =>
    asBen(
      people,
      "SELECT public.revoke_membership($1, $2, 'Leaves the team') AS r",
      [people.anna.assignment],
    ),
};

export const CHANGE_ROLE: QueuedCommand = {
  name: "change_membership_role",
  prepare: async (db, people) => {
    const { version } = await one(
      db,
      "SELECT updated_at::text AS version FROM authz.memberships WHERE id = $1",
      [people.anna.assignment],
    );

    return asBen(
      people,
      "SELECT public.change_membership_role($1, $2, 'staff', 'development', false, 'Moves team', $3::timestamptz) AS r",
      [people.anna.assignment, version],
    );
  },
};

export const WITHDRAW_ENTITIES: QueuedCommand = {
  name: "set_assignment_legal_entity",
  prepare: async (db, people) => {
    outcomeOf(await scope(people, true)(db));

    return scope(people, false);
  },
};

const GIVE_ENTITIES: QueuedCommand = {
  name: "set_assignment_legal_entity, giving,",
  prepare: async (_db, people) => scope(people, true),
};

export const INVITE: QueuedCommand = {
  name: "invite_member",
  prepare: async (_db, people) =>
    asBen(
      people,
      "SELECT public.invite_member($1, $2, 'staff', 'finance', false, 'Joins the team') AS r",
      [uniqueEmail("invited")],
    ),
};

const CREATE_INVITATION: QueuedCommand = {
  name: "create_member_invitation",
  prepare: async (db, people) => {
    await db.query(
      `INSERT INTO public.tenant_email_settings
         (tenant_id, is_connected, domain_authenticated, resend_api_key_encrypted, default_from_email, default_from_name)
       VALUES ($1, true, true, 'fixture-key', 'noreply@example.org', 'Agents at work')
       ON CONFLICT (tenant_id) DO NOTHING`,
      [people.tenant],
    );

    return asBen(
      people,
      "SELECT public.create_member_invitation($1, $2, 'staff', 'finance', false, 'Joins the team', gen_random_uuid()) AS r",
      [uniqueEmail("created")],
    );
  },
};

const OWN_CARE: QueuedCommand = {
  name: "set_own_member_care",
  prepare: async (_db, people) =>
    asBen(
      people,
      "SELECT public.set_own_member_care($1, false, 'Not needed') AS r",
      [],
    ),
};

const INVITE_WORKER: QueuedCommand = {
  name: "invite_worker",
  prepare: async (db, people) => {
    const { id } = await one(
      db,
      `INSERT INTO public.legal_entities (tenant_id, name, legal_name, country_code, currency)
       VALUES ($1, 'North', 'North', 'US', 'usd') RETURNING id`,
      [people.tenant],
    );

    return asBen(
      people,
      "SELECT public.invite_worker($1, $2, NULL, 'Kim', 'Kim Example', NULL, NULL, $3, 'Joins the field') AS r",
      [uniqueEmail("worker"), id],
    );
  },
};

const REVOKE_INVITATION: QueuedCommand = {
  name: "revoke_membership_invitation",
  prepare: async (db, people) => {
    const { invitation_id } = await invited(db, people, uniqueEmail("late"));

    return asBen(
      people,
      "SELECT public.revoke_membership_invitation($1, $2, 'Sent by mistake') AS r",
      [invitation_id],
    );
  },
};

const ACCEPT_INVITATION: QueuedCommand = {
  name: "accept_membership_invitation",
  prepare: async (db, people) => {
    const person = await login(db);
    const { selector, verifier } = await invited(db, people, person.email);

    return (session) =>
      asCaller(
        session,
        { user: person.user, tenant: people.tenant, assignment: "" },
        "SELECT public.accept_membership_invitation($1, $2) AS r",
        [readText(selector), readText(verifier)],
        null,
      );
  },
};

const DEDUCTIBILITY: QueuedCommand = {
  name: "set_deductibility_default",
  prepare: async (_db, people) =>
    asBen(
      people,
      "SELECT public.set_deductibility_default($1, NULL, 'fully_deductible', 'New policy') AS r",
      [],
    ),
};

export const COMMANDS = [
  REVOKE,
  CHANGE_ROLE,
  WITHDRAW_ENTITIES,
  GIVE_ENTITIES,
  INVITE,
  CREATE_INVITATION,
  OWN_CARE,
  INVITE_WORKER,
  REVOKE_INVITATION,
  ACCEPT_INVITATION,
  DEDUCTIBILITY,
];

export const STOP: QueuedCommand = {
  name: "stop_agent",
  prepare: async (db, people) => {
    const { id } = await one(
      db,
      "SELECT id FROM authz.service_accounts WHERE tenant_id = $1",
      [people.tenant],
    );

    return asBen(people, "SELECT public.stop_agent($1, $2, NULL) AS r", [id]);
  },
};

import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, vi } from "vitest";
import { z } from "zod";

import type { recordSupportRequestSchema } from "../../../../packages/api/src/admin/support-hub/schemas";
import { readRow, readRows } from "../../../fixtures/pg-results";
import { removeTenantsAndLogins } from "./money-proofs-lane-harness";
import { supportDesks } from "./support-desk-harness";
import type { Desk, Person } from "./support-desk-harness";
import { ADMIN_URL } from "./wp8b-3-p3-harness";

export type RequestInput = z.output<typeof recordSupportRequestSchema>;

export const ACCOUNT = "Quokka <b>called</b> & asked\nfor a receipt.";

export async function supportHub(requests: "true" | "false") {
  vi.resetModules();
  vi.stubEnv("SUPPORT_REQUESTS_ENABLED", requests);

  const cover =
    await import("../../../../packages/api/src/admin/support-hub/cover");

  const requested =
    await import("../../../../packages/api/src/admin/support-hub/recorded-request");

  return {
    createSupportInbox: cover.createSupportInbox,
    readSupportCover: cover.readSupportCover,
    recordSupportRequest: requested.recordSupportRequest,
  };
}

export function supportRequestStack() {
  const db = new Client({ connectionString: ADMIN_URL });
  const desks = supportDesks(db);
  const { tenants, users, person, newDesk, holding } = desks;
  let hub: Awaited<ReturnType<typeof supportHub>>;
  let desk: Desk;

  const rowsOf = async (sql: string, args: unknown[] = []) =>
    readRows((await db.query(sql, args)).rows);

  const inputOf = (change: Partial<RequestInput> = {}): RequestInput => ({
    requestId: randomUUID(),
    inboxId: desk.inbox,
    channel: "phone",
    title: "A receipt for last year",
    account: ACCOUNT,
    personName: "Jo Writer",
    callback: "+1 555 0100, evenings",
    receivedAt: null,
    receivedOn: null,
    ...change,
  });

  const record = async (
    who: Person,
    change: Partial<RequestInput> = {},
  ): Promise<string> => {
    const { conversationId } = await hub.recordSupportRequest(
      who.ports,
      inputOf(change),
    );

    return conversationId;
  };

  const conversationOf = async (id: string) =>
    readRow(
      (
        await rowsOf(
          "SELECT * FROM public.support_conversations WHERE id = $1",
          [id],
        )
      )[0],
    );

  const messagesOf = (id: string) =>
    rowsOf(
      `SELECT id, type, is_private, author ->> 'name' AS author, body ->> 'text' AS text, body ->> 'html' AS html
         FROM public.support_messages WHERE conversation_id = $1 ORDER BY posted_at, id`,
      [id],
    );

  const historyOf = (id: string) =>
    rowsOf(
      `SELECT id::text, verb, actor_profile_id, actor_agent_id, metadata
         FROM public.support_audit_log WHERE conversation_id = $1 ORDER BY created_at, id`,
      [id],
    );

  const requestsOf = (tenant = desk.tenant) =>
    rowsOf(
      "SELECT id FROM public.support_conversations WHERE tenant_id = $1 AND channel <> 'email'",
      [tenant],
    );

  const addInbox = (
    who: Person,
    name: string,
    people: Person[],
    requestId = randomUUID(),
  ) =>
    hub.createSupportInbox(who.ports, {
      requestId,
      name,
      userIds: people.map(({ login }) => login),
    });

  const inboxNames = async (who = desk.ana) =>
    (await hub.readSupportCover(who.ports)).inboxes.map(({ name, people }) => [
      name,
      ...people.map((each) => each.name),
    ]);

  async function ask(
    who: Person,
    fn: string,
    args: Record<string, string | string[] | null>,
  ) {
    const { data, error } = await who.call(
      fn,
      fn.startsWith("support_") ? { p_tenant_id: desk.tenant, ...args } : args,
    );

    if (error) {
      throw Object.assign(new Error(error.message), { code: error.code });
    }

    return data;
  }

  async function outcomeOf(work: Promise<unknown>) {
    try {
      await work;

      return "done";
    } catch (error) {
      return z.object({ code: z.string() }).parse(error).code;
    }
  }

  async function handToCare(id: string) {
    const carer = await person(desk.tenant, "Cam", {
      staffRole: "member_care",
    });

    await ask(carer, "set_sealed_care_receiver", {
      p_user_id: carer.login,
      p_receives: "true",
    });
    await ask(desk.ana, "transfer_support_conversation", {
      p_conversation_id: id,
    });

    return carer;
  }

  beforeAll(async () => {
    await db.connect();
    hub = await supportHub("true");
  });

  afterAll(async () => {
    vi.unstubAllEnvs();

    try {
      await removeTenantsAndLogins(db, { tenants, users });
    } finally {
      await db.end();
    }
  }, 300_000);

  async function openDesk() {
    desk = await newDesk("A");
    const ana = await desks.agent(desk.ana, desk.tenant);
    await desks.covers(desk.ana, desk);

    return { desk, ana };
  }

  return {
    db,
    desks,
    person,
    newDesk,
    holding,
    rowsOf,
    inputOf,
    record,
    conversationOf,
    messagesOf,
    historyOf,
    requestsOf,
    addInbox,
    inboxNames,
    ask,
    outcomeOf,
    handToCare,
    openHub: () => hub,
    openDesk,
  };
}

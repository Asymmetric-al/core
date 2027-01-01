import { randomUUID } from "node:crypto";

import type { Client } from "pg";
import { vi } from "vitest";
import type { z } from "zod";

import type {
  letInOlderMailSchema,
  registerAddressSetupSchema,
  saveAddressSetupSchema,
} from "../../../../packages/api/src/admin/support-hub/address-setup-schemas";
import type { SupportAddressSetup } from "../../../../packages/api/src/admin/support-hub/address-setup-answers";
import { readRows } from "../../../fixtures/pg-results";
import type { Person } from "./support-desk-harness";

type Asker = Pick<Person, "ports">;

type SaveInput = z.output<typeof saveAddressSetupSchema>;

type RegisterInput = z.output<typeof registerAddressSetupSchema>;

type SeenMail = Pick<z.output<typeof letInOlderMailSchema>, "until" | "count">;

type LetIn = { seen?: SeenMail; requestId?: string };

export async function loadAddressSetup(enabled: "true" | "false") {
  vi.resetModules();
  vi.stubEnv("SUPPORT_ADDRESS_SETUP_ENABLED", enabled);

  return await import("../../../../packages/api/src/admin/support-hub/address-setup");
}

export type AddressSetupService = Awaited<ReturnType<typeof loadAddressSetup>>;

export function addressSetups(db: Client, service: () => AddressSetupService) {
  const rowsOf = async (sql: string, args: unknown[] = []) =>
    readRows((await db.query(sql, args)).rows);

  async function namedInbox(tenant: string, name: string) {
    const id = `inbox-${randomUUID()}`;
    await db.query(
      "INSERT INTO public.support_inboxes (tenant_id, id, name) VALUES ($1, $2, $3)",
      [tenant, id, name],
    );

    return id;
  }

  const save = (who: Asker, input: Partial<SaveInput> = {}) =>
    service().saveAddressSetup(who.ports, {
      requestId: randomUUID(),
      setupId: null,
      expectedRevision: null,
      inboxId: null,
      path: null,
      publicAddress: null,
      mailService: null,
      ...input,
    });

  const change = (
    who: Asker,
    setup: SupportAddressSetup,
    input: Partial<SaveInput>,
  ) =>
    save(who, {
      setupId: setup.id,
      expectedRevision: setup.revision,
      inboxId: setup.inboxId,
      path: setup.path,
      publicAddress: setup.publicAddress,
      mailService: setup.mailService,
      ...input,
    });

  const register = (
    who: Asker,
    setup: SupportAddressSetup,
    input: Partial<RegisterInput> = {},
  ) =>
    service().registerAddressSetup(who.ports, {
      requestId: randomUUID(),
      setupId: setup.id,
      expectedRevision: setup.revision,
      takesFromInboxId: null,
      ...input,
    });

  const activate = (
    who: Asker,
    setup: SupportAddressSetup,
    requestId: string = randomUUID(),
  ) =>
    service().activateAddressSetup(who.ports, {
      requestId,
      setupId: setup.id,
      expectedRevision: setup.revision,
    });

  const cancel = (
    who: Asker,
    setup: SupportAddressSetup,
    requestId: string = randomUUID(),
  ) =>
    service().cancelAddressSetup(who.ports, {
      requestId,
      setupId: setup.id,
      expectedRevision: setup.revision,
    });

  async function setupsFor(who: Asker) {
    const answer = await service().readAddressSetups(who.ports);

    return answer.allowed ? answer.setups : null;
  }

  async function detailsFor(who: Asker, setup: SupportAddressSetup) {
    const answer = await service().readAddressSetup(who.ports, setup.id);

    if (!answer.allowed) {
      throw new Error("This person may not see the setup.");
    }

    return answer;
  }

  async function reviewFor(who: Asker, setup: SupportAddressSetup) {
    const answer = await service().readAddressReview(who.ports, setup.id);

    if (!answer.allowed) {
      throw new Error("This person may not see the setup.");
    }

    return answer;
  }

  async function olderMailFor(who: Asker, setup: SupportAddressSetup) {
    const { olderMail } = await reviewFor(who, setup);

    return olderMail;
  }

  async function letIn(
    who: Asker,
    setup: SupportAddressSetup,
    { seen, requestId = randomUUID() }: LetIn = {},
  ) {
    const { until, count } = seen ?? (await olderMailFor(who, setup));

    return await service().letInOlderSupportMail(who.ports, {
      requestId,
      setupId: setup.id,
      expectedRevision: setup.revision,
      until,
      count,
    });
  }

  async function refusalOf(attempt: Promise<unknown>) {
    try {
      await attempt;
    } catch (error) {
      if (error instanceof service().SupportAddressSetupError) {
        return { refusal: error.refusal, ...error.details };
      }

      throw error;
    }

    throw new Error("Expected a refusal, but the command went through.");
  }

  const historyOf = (tenant: string) =>
    rowsOf(
      `SELECT verb, actor_profile_id, metadata - 'request' AS metadata FROM public.support_audit_log
        WHERE tenant_id = $1 ORDER BY created_at`,
      [tenant],
    );

  async function asGuard(tenant: string, sql: string, args: unknown[] = []) {
    await db.query("BEGIN");

    try {
      await db.query("SET LOCAL ROLE tenant_guard");
      await db.query("SELECT tenant_guard.enter($1)", [tenant]);

      return await rowsOf(sql, args);
    } finally {
      await db.query("ROLLBACK");
    }
  }

  return {
    rowsOf,
    namedInbox,
    save,
    change,
    register,
    activate,
    cancel,
    setupsFor,
    detailsFor,
    reviewFor,
    olderMailFor,
    letIn,
    refusalOf,
    historyOf,
    asGuard,
  };
}

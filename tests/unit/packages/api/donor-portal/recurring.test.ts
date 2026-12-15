import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";

import * as routes from "../../../../../packages/api/src/donor-portal";

import {
  createSetupAdapter,
  donorRecurring,
} from "../../../../../packages/api/src/donor-portal/recurring";

const tenantId = randomUUID();
const userId = randomUUID();
const groupId = randomUUID();
const setupId = randomUUID();
const account = "acct_Example";

const intent = {
  id: "seti_Example",
  status: "succeeded",
  customer: "cus_Example",
  livemode: false,
  usage: "off_session",
  payment_method: {
    id: "pm_Example",
    type: "card",
    customer: "cus_Example",
    card: { brand: "visa", last4: "4242", exp_month: 5, exp_year: 2031 },
  },
};

const key = randomUUID();
const confirm = { revision: 2, key, setupId, setupIntentId: intent.id };

function fixture(answer: unknown = intent) {
  const rpc = vi.fn(async (name: string, _args: Record<string, unknown>) => ({
    data:
      name === "prepare_recurring_pm_setup"
        ? {
            setup_id: setupId,
            group_id: groupId,
            provider_account_id: account,
            customer_id: intent.customer,
            livemode: false,
            revision: 2,
          }
        : name === "attach_recurring_setup"
          ? {
              setup_id: setupId,
              setup_intent_id: intent.id,
            }
          : { outcome: "queued", group_id: groupId, revision: 3, op_id: key },
    error: null,
  }));

  const adapter = {
    createSetupIntent: vi.fn(async () => ({
      setupIntentId: intent.id,
      clientSecret: "fixture",
    })),
    retrieveSetupIntent: vi.fn(async () => answer),
  };

  const dispatch = { sendOperation: vi.fn(async () => undefined) };
  const portal = donorRecurring({ tenantId, userId, rpc, adapter, dispatch });

  return { portal, rpc, adapter, dispatch };
}

it("creates and binds a setup on the commitment account without exposing the customer", async () => {
  const { portal, rpc, adapter } = fixture();
  const result = await portal.setup(groupId, { revision: 2 });
  expect(result).toEqual({
    setupId,
    account,
    clientSecret: "fixture",
    setupIntentId: intent.id,
  });
  expect(adapter.createSetupIntent).toHaveBeenCalledWith(
    expect.objectContaining({
      account,
      customerId: intent.customer,
      idempotencyKey: `rec_setup:${setupId}`,
    }),
  );
  expect(rpc).toHaveBeenLastCalledWith("attach_recurring_setup", {
    p_expected_tenant_id: tenantId,
    p_user_id: userId,
    p_setup: setupId,
    p_setup_intent_id: intent.id,
  });
});

it("uses the verified card only, even when the dispatcher is unavailable", async () => {
  const { portal, rpc, adapter, dispatch } = fixture();
  dispatch.sendOperation.mockRejectedValueOnce(new Error("offline"));
  await expect(portal.confirm(groupId, confirm)).resolves.toMatchObject({
    revision: 3,
  });
  expect(adapter.retrieveSetupIntent).toHaveBeenCalledWith(
    expect.objectContaining({ account, setupIntentId: intent.id }),
  );
  expect(rpc).toHaveBeenLastCalledWith(
    "set_recurring_pm",
    expect.objectContaining({
      p_setup: setupId,
      p_pm_id: intent.payment_method.id,
      p_group: groupId,
      p_rev: 2,
      p_key: key,
      p_card: { ...intent.payment_method.card, setup_intent_id: intent.id },
    }),
  );
  expect(dispatch.sendOperation).toHaveBeenCalledWith(key);
});

it.each([
  { status: "processing" },
  { customer: "cus_Other" },
  { livemode: true },
  { id: "seti_Other" },
  { payment_method: { ...intent.payment_method, customer: "cus_Other" } },
])("rejects an unverified setup %j", async (patch) => {
  const { portal, rpc } = fixture({ ...intent, ...patch });
  await expect(portal.confirm(groupId, confirm)).rejects.toThrow();
  expect(rpc.mock.calls.map(([name]) => name)).not.toContain(
    "set_recurring_pm",
  );
});

it("refuses browser attribution and card metadata before issuing commands", async () => {
  const { portal, rpc } = fixture();
  await expect(
    portal.confirm(groupId, { ...confirm, pmId: "pm_Other" }),
  ).rejects.toThrow();
  await expect(
    portal.cancel(groupId, { revision: 2, key, tenantId }),
  ).rejects.toThrow();
  expect(rpc).not.toHaveBeenCalled();
});

it("retrieves with a params argument before the connected account options", async () => {
  const retrieve = vi.fn(async () => ({
    ...intent,
    payment_method: intent.payment_method.id,
  }));

  const method = vi.fn(async () => intent.payment_method);

  const adapter = createSetupAdapter({
    setupIntents: { create: vi.fn(), retrieve },
    paymentMethods: { retrieve: method },
  });

  await expect(
    adapter.retrieveSetupIntent({
      account,
      setupIntentId: intent.id,
      timeoutMs: 5000,
    }),
  ).resolves.toMatchObject(intent);

  const options = {
    stripeAccount: account,
    timeout: 5000,
    maxNetworkRetries: 0,
  };

  expect(retrieve).toHaveBeenCalledWith(intent.id, {}, options);
  expect(method).toHaveBeenCalledWith(intent.payment_method.id, {}, options);
});

vi.mock("../../../../../packages/api/src/shared/with-operation", () => ({
  withOperation: vi.fn(),
  withPlatformOperation: (_handler: unknown, options: unknown) => options,
}));

it("requires a donor session on every recurring portal endpoint before service access", () => {
  expect(routes).toMatchObject({
    getDonorRecurring: { roleClasses: ["donor"] },
    changeRecurringAmount: { roleClasses: ["donor"] },
    cancelRecurring: { roleClasses: ["donor"] },
    setupRecurringCard: { roleClasses: ["donor"] },
    confirmRecurringCard: { roleClasses: ["donor"] },
  });
});

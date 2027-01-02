import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";

import { AuthClient } from "@supabase/supabase-js";
import { Stripe } from "../../../../../packages/api/node_modules/stripe/esm/stripe.esm.node.js";
import { isRecord } from "../../../../../packages/api/src/shared/json-coerce";
import { entryAt } from "../../../../../packages/api/tests/fixtures/defined";
import { createFakeSupabaseClient } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { offlineFetch } from "../../../../../packages/api/tests/unit/offline-supabase";
import { callerHeaders, rpcFetch } from "../admin/organization-funds-fixture";
import type { Caller } from "../admin/organization-funds-fixture";
import type { DonorRecurringRpc } from "../../../../../packages/api/src/donor-portal/recurring";
import * as routes from "../../../../../packages/api/src/donor-portal";

import {
  createSetupAdapter,
  donorRecurring,
} from "../../../../../packages/api/src/donor-portal/recurring";

const tenantId = randomUUID();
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
const lineId = randomUUID();
const confirm = { revision: 2, key, setupId, setupIntentId: intent.id };

const parkedStop = {
  group_id: groupId,
  op_id: randomUUID(),
  outcome: "parked",
  status: "stop_pending",
  revision: 3,
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function recurringResult(name: string) {
  if (name === "prepare_recurring_pm_setup") {
    return {
      setup_id: setupId,
      group_id: groupId,
      provider_account_id: account,
      customer_id: intent.customer,
      livemode: false,
      revision: 2,
    };
  }

  if (name === "attach_recurring_setup") {
    return {
      setup_id: setupId,
      setup_intent_id: intent.id,
    };
  }

  return { outcome: "queued", group_id: groupId, revision: 3, op_id: key };
}

function fixture(answer = intent) {
  const rpc = vi.fn<DonorRecurringRpc>(async (name) => ({
    data: recurringResult(name),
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
  const portal = donorRecurring({ tenantId, rpc, adapter, dispatch });

  return { portal, rpc, adapter, dispatch };
}

test("creates and binds a setup on the commitment account without exposing the customer", async () => {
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
    p_tenant: tenantId,
    p_setup: setupId,
    p_setup_intent_id: intent.id,
  });
});

test("records a disconnected donor stop without dispatching a provider operation", async () => {
  const { portal, rpc, adapter, dispatch } = fixture();
  rpc.mockResolvedValueOnce({ data: parkedStop, error: null });

  await expect(portal.cancel(groupId, { revision: 2, key })).resolves.toEqual(
    parkedStop,
  );
  expect(rpc).toHaveBeenCalledExactlyOnceWith("cancel_recurring", {
    p_tenant: tenantId,
    p_group: groupId,
    p_rev: 2,
    p_key: key,
  });
  expect(dispatch.sendOperation).not.toHaveBeenCalled();
  expect(adapter.createSetupIntent).not.toHaveBeenCalled();
  expect(adapter.retrieveSetupIntent).not.toHaveBeenCalled();
});

test("uses the verified card only, even when the dispatcher is unavailable", async () => {
  const { portal, rpc, adapter, dispatch } = fixture();
  dispatch.sendOperation.mockRejectedValueOnce(new Error("offline"));
  await expect(portal.confirm(groupId, confirm)).resolves.toMatchObject({
    revision: 3,
  });
  expect(adapter.retrieveSetupIntent).toHaveBeenCalledWith(
    expect.objectContaining({ account, setupIntentId: intent.id }),
  );
  expect(rpc).toHaveBeenLastCalledWith("set_recurring_pm", {
    p_tenant: tenantId,
    p_setup: setupId,
    p_pm_id: intent.payment_method.id,
    p_group: groupId,
    p_rev: 2,
    p_key: key,
    p_card: { ...intent.payment_method.card, setup_intent_id: intent.id },
  });
  expect(dispatch.sendOperation).toHaveBeenCalledWith(key);
});

test.each([
  { status: "processing" },
  { customer: "cus_Other" },
  { livemode: true },
  { id: "seti_Other" },
  { payment_method: { ...intent.payment_method, customer: "cus_Other" } },
])("rejects an unverified setup %j", async (patch) => {
  const { portal, rpc } = fixture({ ...intent, ...patch });
  await expect(portal.confirm(groupId, confirm)).rejects.toThrow(
    "Complete card verification first.",
  );
  expect(rpc.mock.calls.map(([name]) => name)).not.toContain(
    "set_recurring_pm",
  );
});

test("refuses browser attribution and card metadata before issuing commands", async () => {
  const { portal, rpc } = fixture();
  await expect(
    portal.confirm(groupId, { ...confirm, pmId: "pm_Other" }),
  ).rejects.toThrow("pmId");
  await expect(
    portal.cancel(groupId, { revision: 2, key, tenantId }),
  ).rejects.toThrow("tenantId");
  expect(rpc).not.toHaveBeenCalled();
});

test("retrieves with a params argument before the connected account options", async () => {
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

const sample = createFakeSupabaseClient(async () => {
  throw new Error("The SDK sample must not send a request");
});

function sharesMethod<
  T extends object,
  K extends keyof T & ("setHeader" | "onAuthStateChange"),
>(prototype: unknown, instance: T, name: K): prototype is Pick<T, K> {
  return (
    isRecord(prototype) &&
    name in prototype &&
    prototype[name] === instance[name]
  );
}

function observeCursorHeaders() {
  const query = sample.rpc("donor_recurring_commitments", {
    p_tenant: tenantId,
    p_limit: 51,
  });

  const prototype = Reflect.getPrototypeOf(query);

  if (!sharesMethod(prototype, query, "setHeader")) {
    throw new Error("Missing PostgREST header writer");
  }

  return vi.spyOn(prototype, "setHeader");
}

function observeSession() {
  const prototype = Reflect.getPrototypeOf(sample.auth);

  if (!sharesMethod(prototype, sample.auth, "onAuthStateChange")) {
    throw new Error("Missing session registration");
  }

  const auth = vi.spyOn(AuthClient.prototype, "onAuthStateChange");
  const session = vi.spyOn(prototype, "onAuthStateChange");

  return () => new Set([...auth.mock.contexts, ...session.mock.contexts]);
}

function signIn(role: "staff" | "donor") {
  const userId = randomUUID();

  const caller: Caller = {
    userId,
    profileId: userId,
    tenantId,
    role,
    email: null,
    assignmentId: randomUUID(),
    staffRole: role === "staff" ? "development" : null,
    isTenantAdmin: false,
    revision: "1",
  };

  const session = observeSession();

  const stripe = vi.spyOn(
    Stripe.resources.Subscriptions.prototype,
    "initialize",
  );

  const rpc = vi
    .fn<Parameters<typeof rpcFetch>[1]>()
    .mockResolvedValue({ data: [], error: null });

  const transport = rpcFetch(caller, rpc);
  const requests = offlineFetch((_url, outgoing) => transport(outgoing));

  function request(
    path: string,
    body?: Record<string, string | number | null | undefined>,
  ) {
    return new NextRequest(`http://localhost/api/donor/recurring${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        ...callerHeaders(caller),
        "content-type": "application/json",
        "sec-fetch-site": "same-origin",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  return { session, stripe, rpc, request, requests };
}

test.each([
  ["list", routes.getDonorRecurring, "", undefined],
  [
    "amount",
    routes.changeRecurringAmount,
    `/${groupId}/amount`,
    { revision: 2, key, lineId: randomUUID(), cents: 800, fee: 0 },
  ],
  [
    "cancel",
    routes.cancelRecurring,
    `/${groupId}/cancel`,
    { revision: 2, key },
  ],
  [
    "skip",
    routes.skipRecurringGift,
    `/${groupId}/skip`,
    { revision: 2, key, date: "2027-02-10" },
  ],
  [
    "pause",
    routes.pauseRecurringGift,
    `/${groupId}/pause`,
    { revision: 2, key, startsOn: "2027-02-11", resumesOn: "2027-09-01" },
  ],
  [
    "pause review",
    routes.previewRecurringPause,
    `/${groupId}/pause`,
    undefined,
  ],
  [
    "resume",
    routes.resumeRecurringGift,
    `/${groupId}/resume`,
    { revision: 2, key, endsOn: "2027-04-01" },
  ],
  [
    "resume review",
    routes.previewRecurringResume,
    `/${groupId}/resume`,
    undefined,
  ],
  [
    "destinations",
    routes.listRecurringDestinations,
    `/${groupId}/destinations`,
    undefined,
  ],
  [
    "line end",
    routes.endRecurringLine,
    `/${groupId}/end-line`,
    { revision: 2, key, lineId: randomUUID(), nextDate: "2027-02-10" },
  ],
  [
    "next date",
    routes.changeRecurringNextDate,
    `/${groupId}/next-date`,
    { revision: 2, key, date: "2027-02-17", nextDate: "2027-02-10" },
  ],
  [
    "setup",
    routes.setupRecurringCard,
    `/${groupId}/payment-method/setup`,
    { revision: 2 },
  ],
  [
    "confirm",
    routes.confirmRecurringCard,
    `/${groupId}/payment-method/confirm`,
    confirm,
  ],
] as const)(
  "refuses a staff session on the donor %s route before service access",
  async (_name, handler, path, body) => {
    const { request, session, rpc, stripe } = signIn("staff");

    const response = await handler(request(path, body), {
      params: Promise.resolve({ groupId }),
    });

    expect(response.status).toBe(403);
    const clients = session();
    expect(clients.size).toBe(1);

    for (const client of clients) {
      expect(client).not.toHaveProperty(["headers", "x-asym-tenant"]);
      expect(client).not.toHaveProperty(["headers", "x-asym-assignment"]);
    }

    expect(rpc).not.toHaveBeenCalled();
    expect(stripe).not.toHaveBeenCalled();
  },
);

test("allows the signed-in donor to request a stop on their own session", async () => {
  const { request, rpc, stripe, session } = signIn("donor");
  rpc.mockResolvedValueOnce({
    data: {
      group_id: groupId,
      op_id: randomUUID(),
      outcome: "queued",
      status: "stop_pending",
      revision: 3,
    },
    error: null,
  });

  const response = await routes.cancelRecurring(
    request(`/${groupId}/cancel`, { revision: 2, key }),
    { params: Promise.resolve({ groupId }) },
  );

  expect(response.status).toBe(202);
  expect(session().size).toBe(2);
  await expect(response.json()).resolves.toEqual({
    status: "stop_pending",
    revision: 3,
  });
  expect(rpc).toHaveBeenCalledWith("cancel_recurring", {
    p_tenant: tenantId,
    p_group: groupId,
    p_rev: 2,
    p_key: key,
  });
  expect(stripe).not.toHaveBeenCalled();
});

test("asks for one named date on the donor's own session while new gifts are closed", async () => {
  vi.stubEnv("GUEST_GIVING_ENABLED", "false");
  const { request, rpc, stripe } = signIn("donor");
  rpc.mockResolvedValueOnce({
    data: {
      group_id: groupId,
      op_id: randomUUID(),
      outcome: "queued",
      effective_date: "2027-02-10",
      revision: 3,
    },
    error: null,
  });

  const response = await routes.skipRecurringGift(
    request(`/${groupId}/skip`, { revision: 2, key, date: "2027-02-10" }),
    { params: Promise.resolve({ groupId }) },
  );

  expect(response.status).toBe(202);
  await expect(response.json()).resolves.toEqual({
    effectiveDate: "2027-02-10",
    revision: 3,
  });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("skip_recurring_gift", {
    p_tenant: tenantId,
    p_group: groupId,
    p_date: "2027-02-10",
    p_rev: 2,
    p_key: key,
  });
  expect(stripe).not.toHaveBeenCalled();
});

test.each([
  [
    "recurring_skip_too_late",
    "55000",
    409,
    "This gift is already being processed, so it was not skipped. You can choose to skip the one after it.",
  ],
  [
    "recurring_skip_open",
    "55000",
    409,
    "You already asked to skip a gift. You can skip another one after that date.",
  ],
  [
    "Monthly gift changed",
    "40001",
    409,
    "This gift has changed. Reload before trying again.",
  ],
  ["Unknown gift", "P0002", 404, "Monthly gift not found."],
])(
  "answers a skip refused with %s in plain words",
  async (message, code, status, words) => {
    const { portal, rpc, dispatch } = fixture();
    rpc.mockResolvedValueOnce({ data: null, error: { code, message } });

    await expect(
      portal.skip(groupId, { revision: 2, key, date: "2027-02-10" }),
    ).rejects.toMatchObject({ status, message: words });
    expect(dispatch.sendOperation).not.toHaveBeenCalled();
  },
);

test.each([
  { revision: 2, key },
  { revision: 2, key, date: "10 February" },
  { revision: 2, key, date: "2027-02-30" },
  { revision: 2, key, date: "2027-02-10", months: 2 },
])("refuses a skip without exactly one civil date %j", async (body) => {
  const { portal, rpc } = fixture();

  await expect(portal.skip(groupId, body)).rejects.toThrow(z.ZodError);
  expect(rpc).not.toHaveBeenCalled();
});

test("returns a parked stop as pending without disclosing the operation or calling Stripe", async () => {
  const { request, rpc, stripe, session } = signIn("donor");
  rpc.mockResolvedValueOnce({ data: parkedStop, error: null });

  const response = await routes.cancelRecurring(
    request(`/${groupId}/cancel`, { revision: 2, key }),
    { params: Promise.resolve({ groupId }) },
  );

  expect(response.status).toBe(202);
  await expect(response.json()).resolves.toEqual({
    outcome: "parked",
    status: "stop_pending",
    revision: 3,
  });
  expect(session().size).toBe(2);
  expect(rpc).toHaveBeenCalledExactlyOnceWith("cancel_recurring", {
    p_tenant: tenantId,
    p_group: groupId,
    p_rev: 2,
    p_key: key,
  });
  expect(stripe).not.toHaveBeenCalled();
});

function monthlyCommitment() {
  return {
    group_id: randomUUID(),
    status: "active",
    can_edit: false,
    revision: 1,
    ctrl_state: "managed",
    amount_cents: 2500,
    currency: "usd",
    lines: [],
    giving_tz: "UTC",
    anchor_date: "2026-11-30",
    next_date: "2026-12-30",
    invoice_status: "paid",
    cover_fees: false,
    card_rate_bps: 220,
    pm_brand: null,
    pm_last4: null,
    pm_exp_month: null,
    pm_exp_year: null,
  };
}

test("keeps the stop permission separate from lost control and edit permission", async () => {
  const { request, rpc } = signIn("donor");
  const gift = { ...monthlyCommitment(), ctrl_state: "control_lost" };

  const commitments = [
    { ...gift, can_request_stop: true },
    { ...gift, group_id: randomUUID(), can_request_stop: false },
    { ...gift, group_id: randomUUID() },
  ];

  rpc.mockResolvedValueOnce({ data: commitments, error: null });

  const response = await routes.getDonorRecurring(request(""));

  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toEqual({
    commitments,
    nextCursor: null,
  });
});

test("returns a bounded first page with a cursor only when another monthly gift exists", async () => {
  const { request, rpc, requests } = signIn("donor");

  const rows = Array.from({ length: 51 }, monthlyCommitment);

  rpc.mockResolvedValueOnce({ data: rows, error: null });
  const page = await routes.getDonorRecurring(request(""));
  const last = entryAt(rows, 49).group_id;
  expect(page.status).toBe(200);
  await expect(page.json()).resolves.toEqual({
    commitments: rows.slice(0, 50),
    nextCursor: `current:${last}`,
  });
  expect(rpc).toHaveBeenCalledWith("donor_recurring_commitments", {
    p_tenant: tenantId,
    p_limit: 51,
  });

  const setHeader = observeCursorHeaders();

  rpc.mockResolvedValueOnce({
    data: rows.slice(50),
    error: null,
  });

  const later = await routes.getDonorRecurring(
    request(`?after=current:${last}`),
  );

  expect(later.status).toBe(200);
  expect(setHeader).toHaveBeenCalledWith("x-asym-recurring-after", last);
  expect(setHeader).toHaveBeenCalledWith("x-asym-recurring-current", "true");
  const headers = entryAt(requests, requests.length - 1).headers;
  expect(headers.get("x-asym-recurring-after")).toBe(last);
  expect(headers.get("x-asym-recurring-current")).toBe("true");
  await expect(later.json()).resolves.toEqual({
    commitments: rows.slice(50),
    nextCursor: null,
  });
});

test.each([
  ["history:", "false"],
  ["", null],
])("reads an older monthly page with a %s cursor", async (prefix, current) => {
  const { request, rpc, requests } = signIn("donor");
  const setHeader = observeCursorHeaders();
  rpc.mockResolvedValueOnce({ data: [], error: null });

  const result = await routes.getDonorRecurring(
    request(`?after=${prefix}${groupId}`),
  );

  expect(result.status).toBe(200);
  expect(setHeader).toHaveBeenCalledWith("x-asym-recurring-after", groupId);

  const expected = [["x-asym-recurring-after", groupId]];

  if (current !== null) {
    expected.push(["x-asym-recurring-current", current]);
  }

  expect(setHeader.mock.calls).toEqual(expected);
  const headers = entryAt(requests, requests.length - 1).headers;
  expect(headers.get("x-asym-recurring-after")).toBe(groupId);
  expect(headers.get("x-asym-recurring-current")).toBe(current);
});

test("rejects a malformed monthly gift cursor before calling the database", async () => {
  const { request, rpc } = signIn("donor");
  const response = await routes.getDonorRecurring(request("?after=not-an-id"));
  expect(response.status).toBe(400);
  expect(rpc).not.toHaveBeenCalled();
});

const plan = {
  action: "pause",
  revision: 2,
  starts_on: "2027-02-11",
  resumes_on: "2027-09-01",
  ends_on: null,
  today_goes_through: true,
  today_stays_paused: false,
  first_paused: "2027-03-10",
  paused_count: 6,
  paused_dates: ["2027-03-10"],
  next_dates: ["2027-09-10", "2027-10-10", "2027-11-10"],
  final_date: null,
};

const pauseBody = {
  revision: 2,
  key,
  startsOn: "2027-02-11",
  resumesOn: "2027-09-01",
};

const resumeBody = { revision: 2, key, endsOn: "2027-04-01" };

test.each([
  {
    name: "a pause with an end date",
    handler: routes.pauseRecurringGift,
    path: "pause",
    body: pauseBody,
    command: "pause_recurring_gift",
    args: { p_starts_on: "2027-02-11", p_resumes_on: "2027-09-01" },
  },
  {
    name: "a pause without an end date",
    handler: routes.pauseRecurringGift,
    path: "pause",
    body: { ...pauseBody, resumesOn: null },
    command: "pause_recurring_gift",
    args: { p_starts_on: "2027-02-11", p_resumes_on: null },
  },
  {
    name: "a resume",
    handler: routes.resumeRecurringGift,
    path: "resume",
    body: resumeBody,
    command: "resume_recurring_gift",
    args: { p_ends_on: "2027-04-01" },
  },
])(
  "asks for $name on the donor's own session",
  async ({ handler, path, body, command, args }) => {
    vi.stubEnv("GUEST_GIVING_ENABLED", "false");
    const { request, rpc } = signIn("donor");
    rpc.mockResolvedValueOnce({
      data: {
        group_id: groupId,
        op_id: randomUUID(),
        outcome: "queued",
        revision: 3,
      },
      error: null,
    });

    const response = await handler(request(`/${groupId}/${path}`, body), {
      params: Promise.resolve({ groupId }),
    });

    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual({ revision: 3 });
    expect(rpc).toHaveBeenCalledExactlyOnceWith(command, {
      p_tenant: tenantId,
      p_group: groupId,
      p_rev: 2,
      p_key: key,
      ...args,
    });
  },
);

test("records a pause that needs nothing at Stripe without sending anything", async () => {
  const { portal, rpc, dispatch } = fixture();

  const recorded = {
    outcome: "recorded",
    group_id: groupId,
    revision: 3,
    op_id: null,
  };

  rpc.mockResolvedValueOnce({ data: recorded, error: null });

  await expect(portal.pause(groupId, pauseBody)).resolves.toEqual(recorded);
  expect(dispatch.sendOperation).not.toHaveBeenCalled();
});

test("keeps a requested pause when it cannot be sent at once", async () => {
  const { portal, dispatch } = fixture();
  dispatch.sendOperation.mockRejectedValueOnce(new Error("offline"));

  await expect(portal.pause(groupId, pauseBody)).resolves.toMatchObject({
    outcome: "queued",
    revision: 3,
  });
});

test.each([
  [
    routes.previewRecurringPause,
    "pause?resumesOn=2027-09-01",
    "pause",
    "2027-09-01",
  ],
  [routes.previewRecurringPause, "pause", "pause", null],
  [routes.previewRecurringResume, "resume", "resume", null],
] as const)(
  "answers the review of %s %s from the database and changes nothing",
  async (handler, path, action, resumesOn) => {
    const { request, rpc, stripe } = signIn("donor");
    rpc.mockResolvedValueOnce({ data: { ...plan, action }, error: null });

    const response = await handler(request(`/${groupId}/${path}`), {
      params: Promise.resolve({ groupId }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ...plan, action });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("preview_recurring_pause", {
      p_tenant: tenantId,
      p_group: groupId,
      p_action: action,
      p_resumes_on: resumesOn,
    });
    expect(stripe).not.toHaveBeenCalled();
  },
);

const pauseBusy =
  "An earlier change to this gift is still being confirmed, so nothing was changed. Try again later.";

test.each([
  [
    "recurring_pause_date_invalid",
    "22023",
    409,
    "Choose a later day to resume.",
  ],
  [
    "recurring_pause_unchanged",
    "22023",
    409,
    "This gift is already paused that way.",
  ],
  ["recurring_not_paused", "55000", 409, "This gift is not paused any more."],
  ["recurring_change_unsendable", "55000", 409, pauseBusy],
  [
    "Monthly gift changed",
    "40001",
    409,
    "This gift has changed. Reload before trying again.",
  ],
  ["Unknown gift", "P0002", 404, "Monthly gift not found."],
])(
  "answers a pause or resume refused with %s in plain words",
  async (message, code, status, words) => {
    const { portal, rpc, dispatch } = fixture();
    rpc.mockResolvedValue({ data: null, error: { code, message } });

    await expect(portal.pause(groupId, pauseBody)).rejects.toMatchObject({
      status,
      message: words,
    });
    await expect(portal.resume(groupId, resumeBody)).rejects.toMatchObject({
      status,
      message: words,
    });
    await expect(portal.preview(groupId, "resume", null)).rejects.toMatchObject(
      {
        status,
        message: words,
      },
    );
    expect(dispatch.sendOperation).not.toHaveBeenCalled();
  },
);

test("tells a donor whose card fee changed meanwhile, with a code of its own", async () => {
  const { request, rpc, stripe } = signIn("donor");
  rpc.mockResolvedValueOnce({
    data: null,
    error: { code: "55000", message: "recurring_fee_changed" },
  });

  const response = await routes.changeRecurringAmount(
    request(`/${groupId}/amount`, {
      revision: 2,
      key,
      lineId,
      cents: 20_000,
      fee: 628,
    }),
    { params: Promise.resolve({ groupId }) },
  );

  expect(response.status).toBe(409);
  await expect(response.json()).resolves.toMatchObject({
    error: "The card fee changed. Check the new total.",
    code: "fee_changed",
  });
  expect(stripe).not.toHaveBeenCalled();
});

test("still calls an amount that can't be right a mistake in the request", async () => {
  const { portal, rpc } = fixture();
  rpc.mockResolvedValueOnce({
    data: null,
    error: { code: "22023", message: "Invalid monthly amount or line" },
  });

  await expect(
    portal.amount(groupId, { revision: 2, key, lineId, cents: 20_000, fee: 0 }),
  ).rejects.toMatchObject({
    status: 400,
    message: "Check the amount and try again.",
  });
});

test("says that an amount leaves too little after another part ends", async () => {
  const { portal, rpc, dispatch } = fixture();
  rpc.mockResolvedValueOnce({
    data: null,
    error: { code: "22023", message: "recurring_rest_too_small" },
  });

  await expect(
    portal.amount(groupId, { revision: 2, key, lineId, cents: 25, fee: 0 }),
  ).rejects.toMatchObject({
    status: 409,
    message:
      "The rest of your gift would be too small to charge. Raise it first, or stop the monthly gift.",
  });
  expect(dispatch.sendOperation).not.toHaveBeenCalled();
});

test("says why a paused gift cannot be skipped", async () => {
  const { portal, rpc } = fixture();
  rpc.mockResolvedValueOnce({
    data: null,
    error: { code: "55000", message: "recurring_gift_paused" },
  });

  await expect(
    portal.skip(groupId, { revision: 2, key, date: "2027-02-10" }),
  ).rejects.toMatchObject({
    status: 409,
    message: "This gift is paused, so there is no gift to skip.",
  });
});

test.each([
  { revision: 2, key, resumesOn: null },
  { revision: 2, key, startsOn: "2027-02-11" },
  { ...pauseBody, resumesOn: "" },
  { ...pauseBody, resumesOn: "2027-02-30" },
  { ...pauseBody, months: 2 },
])("refuses a pause that does not name both of its ends %j", async (body) => {
  const { portal, rpc } = fixture();

  await expect(portal.pause(groupId, body)).rejects.toThrow(z.ZodError);
  expect(rpc).not.toHaveBeenCalled();
});

test.each([
  { revision: 2, key },
  { ...resumeBody, endsOn: null },
])("refuses a resume without the day it ends on %j", async (body) => {
  const { portal, rpc } = fixture();

  await expect(portal.resume(groupId, body)).rejects.toThrow(z.ZodError);
  expect(rpc).not.toHaveBeenCalled();
});

const lineBody = { revision: 2, key, lineId, nextDate: "2027-02-10" };
const fundId = randomUUID();

test.each([
  {
    name: "a new destination",
    handler: routes.changeRecurringDestination,
    path: "destination",
    body: { ...lineBody, fundId, missionaryId: null },
    command: "change_recurring_destination",
    args: {
      p_line: lineId,
      p_fund: fundId,
      p_missionary: null,
      p_next: "2027-02-10",
    },
  },
  {
    name: "a last date",
    handler: routes.setRecurringLastDate,
    path: "last-date",
    body: { ...lineBody, lastDate: "2027-06-10" },
    command: "set_recurring_last_date",
    args: { p_line: lineId, p_last: "2027-06-10", p_next: "2027-02-10" },
  },
  {
    name: "no last date",
    handler: routes.setRecurringLastDate,
    path: "last-date",
    body: { ...lineBody, lastDate: null },
    command: "set_recurring_last_date",
    args: { p_line: lineId, p_last: null, p_next: "2027-02-10" },
  },
  {
    name: "the end of one line",
    handler: routes.endRecurringLine,
    path: "end-line",
    body: lineBody,
    command: "end_recurring_line",
    args: { p_line: lineId, p_next: "2027-02-10" },
  },
  {
    name: "another next date",
    handler: routes.changeRecurringNextDate,
    path: "next-date",
    body: { revision: 2, key, date: "2027-02-17", nextDate: "2027-02-10" },
    command: "change_recurring_next_date",
    args: { p_date: "2027-02-17", p_next: "2027-02-10" },
  },
])(
  "asks for $name on the donor's own session",
  async ({ handler, path, body, command, args }) => {
    const { request, rpc, stripe } = signIn("donor");
    rpc.mockResolvedValueOnce({
      data: {
        group_id: groupId,
        op_id: null,
        outcome: "recorded",
        revision: 3,
        effective_date: "2027-02-10",
      },
      error: null,
    });

    const response = await handler(request(`/${groupId}/${path}`, body), {
      params: Promise.resolve({ groupId }),
    });

    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual({
      revision: 3,
      effectiveDate: "2027-02-10",
    });
    expect(rpc).toHaveBeenCalledExactlyOnceWith(command, {
      p_tenant: tenantId,
      p_group: groupId,
      p_rev: 2,
      p_key: key,
      ...args,
    });
    expect(stripe).not.toHaveBeenCalled();
  },
);

const changePlan = {
  action: "end",
  revision: 2,
  next_date: "2027-02-10",
  next_dates: ["2027-02-10", "2027-03-10"],
  line: {
    line_id: lineId,
    label: "Clean Water",
    amount_cents: 4000,
    last_date: null,
  },
  target_label: null,
  last_date: "2027-01-20",
  final_date: null,
  today_goes_through: false,
  rest_cents: 3500,
};

const noTarget = { p_fund: null, p_missionary: null };

test.each([
  [
    routes.previewRecurringDestination,
    `destination?lineId=${lineId}&fundId=${fundId}`,
    "destination",
    { p_line: lineId, p_fund: fundId, p_missionary: null, p_date: null },
  ],
  [
    routes.previewRecurringLastDate,
    `last-date?lineId=${lineId}&date=2027-06-10`,
    "last_date",
    { p_line: lineId, ...noTarget, p_date: "2027-06-10" },
  ],
  [
    routes.previewRecurringLineEnd,
    `end-line?lineId=${lineId}`,
    "end",
    { p_line: lineId, ...noTarget, p_date: null },
  ],
  [
    routes.previewRecurringNextDate,
    "next-date?date=2027-02-17",
    "next_date",
    { p_line: null, ...noTarget, p_date: "2027-02-17" },
  ],
] as const)(
  "answers the review of %s %s from the database and changes nothing",
  async (handler, path, action, args) => {
    const { request, rpc, stripe } = signIn("donor");
    rpc.mockResolvedValueOnce({
      data: { ...changePlan, action },
      error: null,
    });

    const response = await handler(request(`/${groupId}/${path}`), {
      params: Promise.resolve({ groupId }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ...changePlan, action });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("preview_recurring_change", {
      p_tenant: tenantId,
      p_group: groupId,
      p_action: action,
      ...args,
    });
    expect(stripe).not.toHaveBeenCalled();
  },
);

test.each([
  ["destination", `destination?lineId=${lineId}`],
  ["destination", `destination?fundId=${fundId}`],
  [
    "destination",
    `destination?lineId=${lineId}&fundId=${fundId}&missionaryId=${fundId}`,
  ],
] as const)(
  "refuses a review of %s without one line and one destination: %s",
  async (_, path) => {
    const { request, rpc } = signIn("donor");

    const response = await routes.previewRecurringDestination(
      request(`/${groupId}/${path}`),
      { params: Promise.resolve({ groupId }) },
    );

    expect(response.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  },
);

test("lists the destinations that match a search", async () => {
  const { request, rpc } = signIn("donor");

  const destinations = [
    { fund_id: fundId, missionary_id: null, label: "Clean Water" },
  ];

  rpc.mockResolvedValueOnce({ data: destinations, error: null });

  const response = await routes.listRecurringDestinations(
    request(`/${groupId}/destinations?search=clean`),
    { params: Promise.resolve({ groupId }) },
  );

  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toEqual({ destinations });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("list_recurring_destinations", {
    p_tenant: tenantId,
    p_group: groupId,
    p_search: "clean",
  });
});

test.each([
  ["recurring_last_line", "55000", 409, /stop the monthly gift/],
  ["recurring_line_ending", "55000", 409, /is ending/],
  ["recurring_rest_too_small", "22023", 409, /too small to charge/],
  ["recurring_target_unavailable", "22023", 409, /isn’t open/],
  ["recurring_target_unchanged", "22023", 409, /already goes there/],
  ["recurring_last_date_invalid", "22023", 409, /on or after your next gift/],
  ["recurring_last_date_unchanged", "22023", 409, /already ends that way/],
  ["recurring_next_date_invalid", "22023", 409, /two days from now/],
  ["recurring_date_after_last", "22023", 409, /after the last day/],
  ["recurring_date_unavailable", "55000", 409, /unpaid gift/],
  ["recurring_date_paused", "55000", 409, /Resume your gift/],
  ["recurring_date_skipped", "55000", 409, /skip a gift/],
  ["recurring_change_unsendable", "55000", 409, /still being confirmed/],
  ["Monthly gift changed", "40001", 409, /Reload/],
  ["Unknown line", "P0002", 404, /not found/],
])(
  "answers a line change refused with %s in plain words",
  async (message, code, status, words) => {
    const { portal, rpc, dispatch } = fixture();
    rpc.mockResolvedValue({ data: null, error: { code, message } });

    const inWords: unknown = expect.stringMatching(words);
    const refusal = { status, message: inWords };

    await expect(portal.endLine(groupId, lineBody)).rejects.toMatchObject(
      refusal,
    );
    await expect(
      portal.previewChange(groupId, {
        action: "end",
        lineId,
        fundId: null,
        missionaryId: null,
        date: null,
      }),
    ).rejects.toMatchObject(refusal);
    expect(dispatch.sendOperation).not.toHaveBeenCalled();
  },
);

test.each([
  { ...lineBody, fundId: null, missionaryId: null },
  { ...lineBody, fundId, missionaryId: fundId },
  { ...lineBody, fundId, missionaryId: null, cents: 1 },
])("refuses a destination that is not exactly one %j", async (body) => {
  const { portal, rpc } = fixture();

  await expect(portal.destination(groupId, body)).rejects.toThrow(z.ZodError);
  expect(rpc).not.toHaveBeenCalled();
});

import { withRequestStore } from "../../../../../../packages/api/tests/unit/next-request-store";
import { ROUTE_REFUSAL_HEADER } from "@asym/database/request-scope-headers";
import type { JsonObject } from "@asym/database/types";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { NextRequest } from "next/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import {
  GET as readDesk,
  POST as save,
} from "../../../../../../apps/admin/app/api/admin/support/address-setups/route";
import { GET as readDetails } from "../../../../../../apps/admin/app/api/admin/support/address-setups/[id]/route";
import { POST as activate } from "../../../../../../apps/admin/app/api/admin/support/address-setups/[id]/activate/route";
import { POST as cancel } from "../../../../../../apps/admin/app/api/admin/support/address-setups/[id]/cancel/route";
import { POST as letIn } from "../../../../../../apps/admin/app/api/admin/support/address-setups/[id]/older-mail/route";
import { POST as register } from "../../../../../../apps/admin/app/api/admin/support/address-setups/[id]/register/route";
import { GET as readReview } from "../../../../../../apps/admin/app/api/admin/support/address-setups/[id]/review/route";
import { GET as readConfirmation } from "../../../../../../apps/admin/app/api/admin/support/address-setups/[id]/confirmation/route";
import { GET as readHeldMail } from "../../../../../../apps/admin/app/api/admin/support/held-mail/route";
import { inngest } from "../../../../../../packages/api/src/workflows/inngest/client";
import { administrator, TENANT } from "../organization-funds-fixture";
import { staffRequests } from "../staff-requests";

vi.hoisted(() => vi.stubEnv("SUPPORT_ADDRESS_SETUP_ENABLED", "true"));

const EVENT = "support/mail-release.requested";
const REQUEST = "5d0a7a0c-52c5-4f0e-9f0e-0f2d8d5f3a11";
const SETUP = "6e0a7a0c-52c5-4f0e-9f0e-0f2d8d5f3a11";
const ADDRESS = "care@support.example.org";

const ada = { id: administrator.userId, name: "Ada" };

const setup = {
  id: SETUP,
  revision: 3,
  generation: 2,
  stage: "capturing",
  inboxId: "care",
  path: "new",
  publicAddress: ADDRESS,
  addresses: { existing: null, new: ADDRESS },
  mailService: null,
  receivingAddress: ADDRESS,
  startedBy: ada,
  startedAt: "2026-12-29T10:00:00+00:00",
  changedBy: ada,
  changedAt: "2026-12-29T10:05:00+00:00",
  activatedBy: null,
  activatedAt: null,
};

const changed = { ...setup, revision: 4 };

const command = vi.fn<(name: string, input: unknown) => Response>();

const staff = staffRequests("support-address", async (url, request) =>
  command(url.pathname.slice("/rest/v1/rpc/".length), await request.json()),
);

const later: (() => Promise<void>)[] = [];

const recordSends = () =>
  vi.spyOn(inngest, "send").mockResolvedValue({ ids: ["event"] });

let send: ReturnType<typeof recordSends>;

type Route = (
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) => Promise<Response>;

async function ask(route: Route, body?: JsonObject, id = SETUP) {
  const request = new NextRequest(
    "https://admin.example.test/api/admin/support",
    {
      method: body ? "POST" : "GET",
      headers: { ...staff.headers(), "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    },
  );

  return await withRequestStore(request, async () => {
    const work = workAsyncStorage.getStore();
    assert.isDefined(work);
    vi.spyOn(work.afterContext, "after").mockImplementation((task) => {
      if (task instanceof Promise) {
        throw new TypeError("Expected work that starts after the answer");
      }

      later.push(async () => {
        await task();
      });
    });

    return await route(request, { params: Promise.resolve({ id }) });
  });
}

async function runLater() {
  for (const task of later.splice(0)) {
    await task();
  }
}

beforeEach(() => {
  staff.select(administrator);
  send = recordSends();
});

afterEach(() => {
  later.length = 0;
  command.mockReset();
  vi.restoreAllMocks();
});

const step = { requestId: REQUEST, expectedRevision: 3 };

const input = {
  p_tenant_id: TENANT,
  p_request_id: REQUEST,
  p_setup_id: SETUP,
  p_expected_revision: 3,
};

const seen = { until: "2026-12-29T10:00:00.123456+00:00", count: 12 };

const steps = [
  {
    what: "registering the address",
    route: register,
    body: { ...step, takesFromInboxId: "help" },
    name: "register_support_address_setup",
    sent: { ...input, p_takes_from_inbox_id: "help" },
    failure: "Failed to keep mail for this address.",
    releases: false,
  },
  {
    what: "activating the address",
    route: activate,
    body: step,
    name: "activate_support_address_setup",
    sent: input,
    failure: "Failed to activate this address.",
    releases: true,
  },
  {
    what: "canceling the setup",
    route: cancel,
    body: step,
    name: "cancel_support_address_setup",
    sent: input,
    failure: "Failed to cancel this setup.",
    releases: false,
  },
  {
    what: "letting older mail in",
    route: letIn,
    body: { ...step, ...seen },
    name: "let_in_older_support_mail",
    sent: { ...input, p_until: seen.until, p_count: seen.count },
    failure: "Failed to let the older mail in.",
    releases: true,
  },
];

describe.each(steps)(
  "$what",
  ({ route, body, name, sent, failure, releases }) => {
    it("is one command for the setup in the path, at the revision somebody saw", async () => {
      command.mockReturnValueOnce(
        Response.json({ outcome: "saved", setup: changed }),
      );

      const response = await ask(route, body);

      await expect(response.json()).resolves.toStrictEqual(changed);
      expect(response.status).toBe(200);
      expect(command).toHaveBeenCalledExactlyOnceWith(name, sent);
    });

    it("says why nothing changed, and what is stored now", async () => {
      command.mockReturnValueOnce(
        Response.json({ outcome: "changed", setup: changed }),
      );

      const response = await ask(route, body);

      expect(response.status).toBe(409);
      expect(response.headers.has(ROUTE_REFUSAL_HEADER)).toBe(true);
      await expect(response.json()).resolves.toStrictEqual({
        code: "setup_changed",
        error:
          "Somebody else changed this setup while you were working. Compare what they saved with what you entered.",
        details: { current: changed },
      });
      expect(later).toStrictEqual([]);
    });

    it("stays unconfirmed after an answer that nobody can read", async () => {
      command.mockReturnValueOnce(Response.json({ outcome: "later" }));

      const response = await ask(route, body);

      expect(response.status).toBe(500);
      expect(response.headers.has(ROUTE_REFUSAL_HEADER)).toBe(false);
      await expect(response.json()).resolves.toStrictEqual({ error: failure });
      expect(later).toStrictEqual([]);
    });

    it("asks nothing for a path that names no setup, or without the revision", async () => {
      const nowhere = await ask(route, body, "care");
      const unseen = await ask(route, { ...body, expectedRevision: null });

      expect(nowhere.status).toBe(404);
      expect(unseen.status).toBe(422);
      expect(command).not.toHaveBeenCalled();
    });

    it(
      releases
        ? "asks for the mail that waits once the answer is out, with IDs only"
        : "releases no mail",
      async () => {
        command.mockReturnValueOnce(
          Response.json({ outcome: "saved", setup: changed }),
        );
        await ask(route, body);

        expect(send).not.toHaveBeenCalled();

        await runLater();

        expect(send.mock.calls).toStrictEqual(
          releases
            ? [
                [
                  {
                    id: `${EVENT}:${SETUP}:4`,
                    name: EVENT,
                    data: {
                      tenantId: TENANT,
                      workflowName: EVENT,
                      schemaVersion: 1,
                      subject: { type: "support_address_setup", id: SETUP },
                    },
                  },
                ],
              ]
            : [],
        );
      },
    );
  },
);

test("activates also when the release of the mail cannot be asked for", async () => {
  const log = vi.spyOn(console, "error").mockReturnValue(undefined);
  send.mockRejectedValue(new Error("raw provider key"));
  command.mockReturnValueOnce(
    Response.json({ outcome: "saved", setup: changed }),
  );

  const response = await ask(activate, step);

  expect(response.status).toBe(200);
  await expect(runLater()).resolves.toBeUndefined();
  expect(log).toHaveBeenCalledExactlyOnceWith(
    "[support-hub] mail_release_not_requested",
  );
});

const draft = {
  requestId: REQUEST,
  setupId: null,
  expectedRevision: null,
  inboxId: "care",
  path: "existing",
  publicAddress: " Care@Church.Example ",
  mailService: "google",
};

async function routesWhileOff() {
  vi.resetModules();
  vi.stubEnv("SUPPORT_ADDRESS_SETUP_ENABLED", "false");

  const off =
    await import("../../../../../../packages/api/src/admin/support-hub/address-setup-routes");

  vi.stubEnv("SUPPORT_ADDRESS_SETUP_ENABLED", "true");

  return off;
}

const OFF = {
  code: "address_setup_off",
  error: "Setting up an email address isn’t available here yet.",
};

test("starts nothing while the switch is off, and still ends what was started", async () => {
  const off = await routesWhileOff();

  const refused = [
    await ask(off.POST, draft),
    await ask(off.POST_REGISTER, { ...step, takesFromInboxId: null }),
  ];

  for (const response of refused) {
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toStrictEqual(OFF);
  }

  expect(command).not.toHaveBeenCalled();

  for (const route of [off.POST_CANCEL, off.POST_OLDER_MAIL]) {
    command.mockReturnValueOnce(
      Response.json({ outcome: "saved", setup: changed }),
    );

    const response = await ask(route, { ...step, ...seen });

    expect(response.status).toBe(200);
  }
});

const live = {
  ...setup,
  stage: "active",
  activatedBy: ada,
  activatedAt: "2026-12-29T10:10:00+00:00",
};

const storedAs = (now: typeof setup | typeof live) => ({
  allowed: true,
  setup: now,
  forwards: false,
  goesTo: null,
  obstacle: null,
  connection: { state: "ready", reason: null, domains: [] },
  mailbox: null,
  route: null,
  records: [],
});

describe("activating while the switch is off", () => {
  it("still lets a live address use its newer test", async () => {
    const off = await routesWhileOff();
    const confirmed = { ...live, revision: 4 };
    command.mockReturnValueOnce(Response.json(storedAs(live)));
    command.mockReturnValueOnce(
      Response.json({ outcome: "saved", setup: confirmed }),
    );

    const response = await ask(off.POST_ACTIVATE, step);

    await expect(response.json()).resolves.toStrictEqual(confirmed);
    expect(command.mock.calls).toStrictEqual([
      [
        "read_support_address_setup",
        { p_tenant_id: TENANT, p_setup_id: SETUP },
      ],
      [
        "activate_support_address_setup",
        {
          p_tenant_id: TENANT,
          p_request_id: REQUEST,
          p_setup_id: SETUP,
          p_expected_revision: 3,
        },
      ],
    ]);
  });

  it.each([
    ["an address that isn’t live yet", storedAs(setup)],
    ["somebody who isn’t an administrator", { allowed: false }],
  ])("starts nothing for %s", async (_what, answer) => {
    const off = await routesWhileOff();
    command.mockReturnValueOnce(Response.json(answer));

    const response = await ask(off.POST_ACTIVATE, step);

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toStrictEqual(OFF);
    expect(command).toHaveBeenCalledExactlyOnceWith(
      "read_support_address_setup",
      { p_tenant_id: TENANT, p_setup_id: SETUP },
    );
  });
});

describe("saving a draft", () => {
  it("keeps the address as its owner writes it, with a domain in lower case", async () => {
    command.mockReturnValueOnce(Response.json({ outcome: "saved", setup }));

    const response = await ask(save, draft);

    await expect(response.json()).resolves.toStrictEqual(setup);
    expect(command).toHaveBeenCalledExactlyOnceWith(
      "save_support_address_setup",
      {
        p_tenant_id: TENANT,
        p_request_id: REQUEST,
        p_setup_id: null,
        p_expected_revision: null,
        p_inbox_id: "care",
        p_path: "existing",
        p_public_address: "Care@church.example",
        p_address_policy: "mailbox/1",
        p_mail_service: "google",
      },
    );
  });

  it("names the field that is wrong", async () => {
    const response = await ask(save, { ...draft, publicAddress: "care" });

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({
      details: {
        fieldErrors: {
          publicAddress: [
            "Enter a full email address, such as care@example.org.",
          ],
        },
      },
    });
    expect(command).not.toHaveBeenCalled();
  });

  it("names the inbox that has the address already", async () => {
    command.mockReturnValueOnce(
      Response.json({ outcome: "address_in_use", inboxId: "help" }),
    );

    const response = await ask(save, draft);

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toStrictEqual({
      code: "setup_address_in_use",
      error: "One of your inboxes already uses this address.",
      details: { inboxId: "help" },
    });
  });
});

describe.each([
  {
    what: "the inboxes and the open setups",
    route: readDesk,
    name: "read_support_address_setups",
    sent: { p_tenant_id: TENANT },
    stored: { allowed: true, inboxes: [], setups: [setup] },
    answer: { allowed: true, inboxes: [], setups: [setup], canStart: true },
    failure: "Failed to load the email addresses.",
  },
  {
    what: "one setup",
    route: readDetails,
    name: "read_support_address_setup",
    sent: { p_tenant_id: TENANT, p_setup_id: SETUP },
    stored: {
      allowed: true,
      setup,
      forwards: false,
      goesTo: null,
      obstacle: { outcome: "connection_not_ready", reason: "missing" },
      connection: { state: "missing", reason: null, domains: [] },
      mailbox: null,
      route: null,
      records: [],
    },
    failure: "Failed to load this setup.",
  },
  {
    what: "the review of a setup",
    route: readReview,
    name: "read_support_address_review",
    sent: { p_tenant_id: TENANT, p_setup_id: SETUP },
    stored: {
      allowed: true,
      setup,
      unmet: [{ outcome: "inbox_not_covered" }, { outcome: "test_unused" }],
      sender: null,
      cover: [],
      waiting: { count: 0, oldestAt: null, expiresAt: null },
      olderMail: {
        count: 0,
        onItsWay: 0,
        more: false,
        oldestAt: null,
        until: seen.until,
      },
    },
    failure: "Failed to load the review of this setup.",
  },
  {
    what: "the code of the mail service",
    route: readConfirmation,
    name: "read_support_forwarding_confirmation",
    sent: { p_tenant_id: TENANT, p_setup_id: SETUP },
    stored: {
      allowed: true,
      confirmation: { state: "code", code: "55918513", receivedAt: seen.until },
    },
    failure: "Failed to load the code of the mail service.",
  },
  {
    what: "the mail that waits",
    route: readHeldMail,
    name: "read_support_held_mail",
    sent: { p_tenant_id: TENANT },
    stored: { allowed: true, count: 0, morePlaces: 0, places: [] },
    failure: "Failed to load the mail that waits.",
  },
])("reading $what", ({ route, name, sent, stored, answer, failure }) => {
  it("shows what the database answers for this organization", async () => {
    command.mockReturnValueOnce(Response.json(stored));

    const response = await ask(route);

    await expect(response.json()).resolves.toStrictEqual(answer ?? stored);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(command).toHaveBeenCalledExactlyOnceWith(name, sent);
  });

  it("tells somebody who is no administrator so, and nothing else", async () => {
    command.mockReturnValueOnce(Response.json({ allowed: false }));

    const response = await ask(route);

    await expect(response.json()).resolves.toStrictEqual({ allowed: false });
  });

  it("never shows an unreadable answer as an empty one", async () => {
    command.mockReturnValueOnce(new Response(null, { status: 204 }));

    const response = await ask(route);

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toStrictEqual({ error: failure });
  });
});

test("lets no older mail in without the time and the number that somebody saw", async () => {
  const wrong = [
    ...[undefined, null, "", "yesterday", "2026-12-29"].map((until) => ({
      until,
    })),
    ...[undefined, null, 0, -1, 1.5, 1001, "12"].map((count) => ({ count })),
  ];

  for (const part of wrong) {
    const response = await ask(letIn, { ...step, ...seen, ...part });

    expect(response.status, JSON.stringify(part)).toBe(422);
  }

  expect(command).not.toHaveBeenCalled();
});

test("reads nothing for a path that names no setup", async () => {
  for (const route of [readDetails, readReview, readConfirmation]) {
    const response = await ask(route, undefined, "care");

    expect(response.status).toBe(404);
  }

  expect(command).not.toHaveBeenCalled();
});

import { createHash } from "node:crypto";

import "next/dist/server/node-environment-baseline";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { createRequestStoreForAPI } from "next/dist/server/async-storage/request-store";
import { createWorkStore } from "next/dist/server/async-storage/work-store";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { openWithVerifier } from "../../../../../packages/api/src/auth/link-seal";
import {
  PROOF_REQUESTED,
  monthlyGiftProofRoute,
  sendMonthlyGiftProof,
} from "../../../../../packages/api/src/donor-portal/recurring-proof";
import type {
  ProofAsk,
  ProofDependencies,
} from "../../../../../packages/api/src/donor-portal/recurring-proof";
import {
  administrator,
  callerFetch,
  callerHeaders,
} from "../admin/organization-funds-fixture";
import type { Caller } from "../admin/organization-funds-fixture";

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";
const GROUP = "6f1d7c53-0a4b-4d38-9f0e-3c1f8f6d2a10";
const USER = "6b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
const LEASE = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const MAILBOX = "giver@example.test";

const ISSUED = {
  host: "donor.example.test",
  expiresAt: "2026-12-20T13:30:00.000Z",
  email: MAILBOX,
};

const SENDER = {
  apiKey: "re_fixture",
  fromEmail: "care@a.example.test",
  fromName: "Give Hope Care",
  replyTo: null,
  id: "sender",
  organization: "Give Hope",
};

function setup(overrides: Partial<ProofDependencies> = {}) {
  const order: string[] = [];

  const start = vi.fn(async () => {
    order.push("start");

    return true;
  });

  const issue = vi.fn<ProofDependencies["issue"]>(async () => {
    order.push("issue");

    return ISSUED;
  });

  const deliver = vi.fn<ProofDependencies["deliver"]>(
    async (_request, _mail, _anchor, onProviderCall) => {
      order.push("deliver");
      onProviderCall();

      return { status: "sent" as const, called: true };
    },
  );

  const deps = {
    readSender: vi.fn(async () => SENDER),
    takeIssuance: vi.fn(async () => true),
    consent: vi.fn(async () => ({ allowed: true })),
    takeLease: vi.fn(async () => LEASE),
    extendLease: vi.fn(async () => true),
    releaseLease: vi.fn(async () => {
      order.push("release");
    }),
    issue,
    deliver,
    endUnsent: vi.fn(async () => {
      order.push("end");
    }),
    ...overrides,
  } satisfies ProofDependencies;

  const ask: ProofAsk = {
    tenantId: TENANT,
    groupId: GROUP,
    userId: USER,
    email: "Giver@Example.test",
    address: "198.51.100.40",
    addressTenantId: null,
    basePath: "",
    start,
  };

  return { ask, deliver, deps, issue, order, start };
}

describe("AL-3339 ISM-29: the monthly gift proof request", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("records the request, then mails a single-use link only to the mailbox the database names, anchored to its link", async () => {
    const { ask, deliver, deps, issue, order } = setup();
    await expect(sendMonthlyGiftProof(ask, deps)).resolves.toBe("sent");
    expect(order).toEqual(["start", "issue", "deliver", "release"]);
    expect(deps.takeIssuance).toHaveBeenCalledWith(
      expect.any(String),
      "198.51.100.40",
    );
    expect(deps.consent).toHaveBeenCalledWith({
      tenantId: TENANT,
      purpose: "auth_monthly_gift_proof",
      email: ask.email,
    });

    const [link] = issue.mock.calls[0] ?? [];
    const [request, mail, anchor] = deliver.mock.calls[0] ?? [];
    expect(link).toMatchObject({
      tenantId: TENANT,
      userId: USER,
      groupId: GROUP,
    });
    expect(request).toMatchObject({
      tenantId: TENANT,
      purpose: "auth_monthly_gift_proof",
      recipient: { kind: "login", id: USER, email: MAILBOX },
    });
    expect(anchor).toEqual({ selector: link?.selector });

    const url = new URL(/https:\/\/\S+/.exec(mail?.text ?? "")?.[0] ?? "");
    expect(url.host).toBe(ISSUED.host);
    expect(url.pathname).toBe(`/auth/link/${link?.selector}`);
    const verifier = url.hash.replace("#v1.", "");

    const token = openWithVerifier(
      link?.sealedCredential ?? Buffer.alloc(0),
      verifier,
      {
        tenantId: TENANT,
        nameGeneration: 0,
        surface: "donor_account",
        kind: "monthly_gift_proof",
        selector: link?.selector ?? "",
      },
    );

    expect(token).not.toBeNull();
    expect(link?.tokenSha256).toEqual(
      createHash("sha256")
        .update(token ?? "", "utf-8")
        .digest(),
    );
    expect(mail?.subject).toBe("Confirm your monthly gift to Give Hope");
    expect(`${mail?.text}${mail?.html}`).not.toContain("@");
    expect(mail?.text).toContain("30 minutes");
  });

  it("binds the outgoing mail recipient strictly to the email the database returned, never the caller's email or any other", async () => {
    const otherMailbox = "someone-else@example.test";

    const { ask, deliver, deps } = setup({
      issue: vi.fn(async () => ({ ...ISSUED, email: otherMailbox })),
    });

    ask.email = otherMailbox;

    await expect(sendMonthlyGiftProof(ask, deps)).resolves.toBe("sent");
    const [request] = deliver.mock.calls[0] ?? [];
    expect(request).toMatchObject({
      recipient: { kind: "login", id: USER, email: otherMailbox },
    });
    expect(request).not.toMatchObject({
      recipient: { email: "Giver@Example.test" },
    });
  });

  it("counts and holds the request for the organization whose address it was asked on", async () => {
    const { ask, deps } = setup();
    await sendMonthlyGiftProof(ask, deps);
    vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
    await sendMonthlyGiftProof(ask, deps);
    await sendMonthlyGiftProof({ ...ask, addressTenantId: TENANT }, deps);

    const [before, shared, own] = vi.mocked(deps.takeIssuance).mock.calls;
    expect(shared).toEqual(before);
    expect(before).toEqual(["giver@example.test", "198.51.100.40"]);
    expect(own).not.toContain("198.51.100.40");

    const leases = vi.mocked(deps.takeLease).mock.calls.flat();
    expect(leases[0]).toBe("giver@example.test");
    expect(leases[1]).not.toBe(leases[0]);
    expect(leases[2]).toBe(leases[1]);
    expect(vi.mocked(deps.extendLease).mock.calls.map(([key]) => key)).toEqual(
      leases,
    );
    expect(vi.mocked(deps.releaseLease).mock.calls.map(([key]) => key)).toEqual(
      leases,
    );
  });

  it.each([
    ["no-sender", { readSender: vi.fn(async () => null) }],
    ["limited", { takeIssuance: vi.fn(async () => false) }],
    ["suppressed", { consent: vi.fn(async () => ({ allowed: false })) }],
    ["leased", { takeLease: vi.fn(async () => null) }],
  ] as const)(
    "records nothing and sends nothing when it is %s",
    async (outcome, override) => {
      const { ask, deps, start } = setup(override);
      await expect(sendMonthlyGiftProof(ask, deps)).resolves.toBe(outcome);
      expect(start).not.toHaveBeenCalled();
      expect(deps.issue).not.toHaveBeenCalled();
      expect(deps.deliver).not.toHaveBeenCalled();
    },
  );

  it("issues and sends nothing when the database refuses the request", async () => {
    const { ask, deps, start, order } = setup();
    start.mockResolvedValueOnce(false);
    await expect(sendMonthlyGiftProof(ask, deps)).resolves.toBe("refused");
    expect(deps.issue).not.toHaveBeenCalled();
    expect(deps.deliver).not.toHaveBeenCalled();
    expect(order).toEqual(["release"]);
  });

  it("sends nothing when no link is issued", async () => {
    const { ask, deps } = setup({ issue: vi.fn(async () => null) });
    await expect(sendMonthlyGiftProof(ask, deps)).resolves.toBe("not-issued");
    expect(deps.deliver).not.toHaveBeenCalled();
  });

  it("ends the link and sends nothing when the issued mailbox is not the signed-in address", async () => {
    const { ask, deps, order } = setup({
      issue: vi.fn(async () => ({ ...ISSUED, email: "other@example.test" })),
    });

    await expect(sendMonthlyGiftProof(ask, deps)).resolves.toBe("mismatch");
    expect(deps.deliver).not.toHaveBeenCalled();
    expect(order).toEqual(["start", "end", "release"]);
  });

  it("ends the link when the send lease is lost before sending", async () => {
    const { ask, deps } = setup({ extendLease: vi.fn(async () => false) });
    await expect(sendMonthlyGiftProof(ask, deps)).resolves.toBe("lease-lost");
    expect(deps.deliver).not.toHaveBeenCalled();
    expect(deps.endUnsent).toHaveBeenCalledOnce();
  });

  it.each([
    ["failed", false, "send-failed", 1],
    ["suppressed", false, "suppressed", 1],
    ["failed", true, "send-failed", 1],
  ] as const)(
    "ends an unsent link when the provider answers %s (called %s)",
    async (status, called, outcome, ended) => {
      const { ask, deps } = setup({
        deliver: vi.fn(async () => ({ status, called })),
      });

      await expect(sendMonthlyGiftProof(ask, deps)).resolves.toBe(outcome);
      expect(deps.endUnsent).toHaveBeenCalledTimes(ended);
    },
  );

  it("keeps a link the provider may have sent, and ends one it never reached, when sending throws", async () => {
    const reached = setup({
      deliver: vi.fn(async (_r, _m, _a, onProviderCall: () => void) => {
        onProviderCall();
        throw new Error("timeout");
      }),
    });

    await expect(
      sendMonthlyGiftProof(reached.ask, reached.deps),
    ).rejects.toThrow("timeout");
    expect(reached.deps.endUnsent).not.toHaveBeenCalled();
    expect(reached.deps.releaseLease).toHaveBeenCalledOnce();

    const unreached = setup({
      deliver: vi.fn(async () => {
        throw new Error("store down");
      }),
    });

    await expect(
      sendMonthlyGiftProof(unreached.ask, unreached.deps),
    ).rejects.toThrow("store down");
    expect(unreached.deps.endUnsent).toHaveBeenCalledOnce();
  });

  it("ends the link when issue throws after a possible database write", async () => {
    const failed = setup({
      issue: vi.fn(async () => {
        throw new Error("lost issue reply");
      }),
    });

    await expect(sendMonthlyGiftProof(failed.ask, failed.deps)).rejects.toThrow(
      "lost issue reply",
    );
    expect(failed.deps.endUnsent).toHaveBeenCalledOnce();
    expect(failed.deps.releaseLease).toHaveBeenCalledOnce();
  });
});

const donorCaller: Caller = {
  ...administrator,
  tenantId: TENANT,
  userId: USER,
  email: MAILBOX,
  role: "donor",
  staffRole: null,
  isTenantAdmin: false,
};

async function runRoute(
  rpcAnswer: Response,
  options: {
    caller?: Caller;
    forwardedFor?: string | null;
    deps?: Partial<ProofDependencies>;
  } = {},
) {
  const caller = options.caller ?? donorCaller;
  const fixture = setup(options.deps);
  const route = monthlyGiftProofRoute(fixture.deps);
  const close: (() => void)[] = [];
  const pending: Promise<unknown>[] = [];
  const afterFailures: unknown[] = [];

  const transport = vi.fn(
    callerFetch(caller, async (url) => {
      if (url.pathname === "/rest/v1/rpc/request_recurring_proof") {
        return rpcAnswer;
      }

      throw new Error(`Unexpected request: ${url.pathname}`);
    }),
  );

  vi.stubGlobal("fetch", transport);

  const headers = new Headers({
    ...callerHeaders(caller),
    "content-type": "application/json",
  });

  if (options.forwardedFor !== null) {
    headers.set("x-forwarded-for", options.forwardedFor ?? "198.51.100.40");
  }

  const request = new NextRequest(
    `https://donor.example.test/api/donor/recurring/${GROUP}/proof`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    },
  );

  const store = createRequestStoreForAPI(
    request,
    request.nextUrl,
    { tags: [], expirationsByCacheKind: new Map() },
    undefined,
    undefined,
    undefined,
  );

  const work = createWorkStore({
    page: request.nextUrl.pathname,
    buildId: "unit",
    deploymentId: "",
    previouslyRevalidatedTags: [],
    renderOpts: {
      cacheLifeProfiles: { default: { stale: 0, revalidate: 0, expire: 60 } },
      cacheComponents: true,
      validationLevel: "warning",
      staticPageGenerationTimeout: 60,
      experimental: {
        authInterrupts: false,
        useCacheTimeout: 60_000,
        durableUseCacheEntries: false,
      },
      waitUntil: (task) => {
        pending.push(task);
      },
      onClose: (notifyClose) => {
        close.push(notifyClose);
      },
      onAfterTaskError: (error) => {
        afterFailures.push(error);
      },
    },
  });

  const response = await workAsyncStorage.run(work, () =>
    workUnitAsyncStorage.run(store, () =>
      route(request, { params: Promise.resolve({ groupId: GROUP }) }),
    ),
  );

  for (const notifyClose of close) {
    notifyClose();
  }

  await Promise.all(pending);
  expect(afterFailures).toEqual([]);

  return { response, fixture };
}

describe("AL-3339 ISM-29: the monthly gift proof route", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("answers with the same 202 body when the proof request is accepted or quietly refused", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const sent = await runRoute(Response.json({ requested: true }));
      expect(sent.response.status).toBe(202);
      await expect(sent.response.json()).resolves.toEqual(PROOF_REQUESTED);
      expect(sent.fixture.deliver).toHaveBeenCalledOnce();

      const refused = await runRoute(Response.json({ requested: false }));
      expect(refused.response.status).toBe(202);
      await expect(refused.response.json()).resolves.toEqual(PROOF_REQUESTED);
      expect(refused.fixture.issue).not.toHaveBeenCalled();

      const missing = await runRoute(
        Response.json(
          { code: "P0002", message: "Unknown gift" },
          { status: 404 },
        ),
      );

      expect(missing.response.status).toBe(202);
      await expect(missing.response.json()).resolves.toEqual(PROOF_REQUESTED);
      expect(missing.fixture.issue).not.toHaveBeenCalled();

      const unauthorized = await runRoute(
        Response.json(
          { code: "42501", message: "Donor assignment required" },
          { status: 403 },
        ),
      );

      expect(unauthorized.response.status).toBe(202);
      await expect(unauthorized.response.json()).resolves.toEqual(
        PROOF_REQUESTED,
      );
      expect(unauthorized.fixture.issue).not.toHaveBeenCalled();
      expect(logged).not.toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
  });

  it("answers 202 and logs a sanitized outage without email or database details when the RPC fails", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const { response, fixture } = await runRoute(
        Response.json(
          {
            code: "57014",
            message: `statement timeout for ${MAILBOX}`,
            details: "private_pg_constraint_detail",
          },
          { status: 500 },
        ),
      );

      expect(response.status).toBe(202);
      await expect(response.json()).resolves.toEqual(PROOF_REQUESTED);
      expect(fixture.issue).not.toHaveBeenCalled();
      expect(fixture.deliver).not.toHaveBeenCalled();
      expect(logged).toHaveBeenCalledExactlyOnceWith(
        "[auth] monthly_gift_proof_link_unavailable",
      );

      const serialized = JSON.stringify(logged.mock.calls);
      expect(serialized).not.toContain(MAILBOX);
      expect(serialized).not.toContain("private_pg_constraint_detail");
      expect(serialized).not.toContain("statement timeout");
    } finally {
      logged.mockRestore();
    }
  });

  it("refuses a non-donor caller with 403 and fails closed with 503 when the client address is absent", async () => {
    const staffResult = await runRoute(Response.json({ requested: true }), {
      caller: administrator,
    });

    expect(staffResult.response.status).toBe(403);
    expect(staffResult.fixture.issue).not.toHaveBeenCalled();

    const noAddress = await runRoute(Response.json({ requested: true }), {
      forwardedFor: null,
    });

    expect(noAddress.response.status).toBe(503);
    expect(noAddress.fixture.issue).not.toHaveBeenCalled();
  });
});

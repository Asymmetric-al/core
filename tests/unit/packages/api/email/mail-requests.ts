import { z } from "zod";
import { Socket } from "node:net";
import { afterEach, beforeEach, vi } from "vitest";
import {
  administrator,
  callerFetch,
} from "../admin/organization-funds-fixture";
import type { AuthContext } from "@asym/auth/context";

export function mailAdministrator(): AuthContext {
  return {
    userId: "user_1",
    profileId: "profile_1",
    email: null,
    tenantId: "tenant_1",
    role: "admin",
    isAuthenticated: true,
    memberships: [
      {
        tenantId: "tenant_1",
        role: "staff",
        staffRole: "development",
        isActive: true,
        isTenantAdmin: true,
      },
    ],
    assignment: {
      assignmentId: "assignment_1",
      tenantId: "tenant_1",
      userId: "user_1",
      revision: "1",
      membershipRole: "staff",
      staffRole: "development",
      isTenantAdmin: true,
    },
  };
}

export function mailRequests() {
  const failures: unknown[] = [];

  const transport = vi.fn<typeof fetch>(async () => {
    throw new Error("Unexpected mail request");
  });

  beforeEach(() => {
    transport.mockReset();
    vi.spyOn(Socket.prototype, "connect").mockImplementation(() => {
      const error = new Error("Unexpected outbound connection");
      failures.push(error);
      throw error;
    });
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        try {
          return await transport(input, init);
        } catch (error) {
          failures.push(error);
          throw error;
        }
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();

    if (
      transport.mock.settledResults.some(
        (result) => result.type !== "fulfilled",
      )
    ) {
      failures.push(new Error("Unsettled or rejected mail request"));
    }

    if (failures.length) {
      throw new AggregateError(failures.splice(0), "Unexpected mail requests");
    }
  });

  return transport;
}

export const mailCaller = administrator;

export function sessionRequests(
  handle: (url: URL, request: Request) => Promise<Response>,
  caller = mailCaller,
): typeof fetch {
  const session = callerFetch(caller, handle);

  return async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);

    if (
      url.origin !== "http://127.0.0.1:54321" ||
      request.headers.get("apikey") !== "test-anon-key"
    ) {
      throw new Error("Unexpected session destination");
    }

    if (
      (url.pathname === "/auth/v1/user" ||
        url.pathname === "/rest/v1/profiles") &&
      request.method !== "GET"
    ) {
      throw new Error("Unexpected caller write");
    }

    if (
      url.pathname === "/rest/v1/rpc/current_user_assignments" &&
      request.method !== "POST"
    ) {
      throw new Error("Unexpected assignments request");
    }

    return await session(request);
  };
}

export function resendDelivery() {
  const answer = vi.fn<
    (message: {
      from: string;
      to: string[];
      html: string;
      text: string;
      subject: string;
    }) => Response
  >(() => {
    throw new Error("Unexpected provider submission");
  });

  beforeEach(() => {
    answer.mockReset();
  });

  async function submit(request: Request) {
    if (
      request.method !== "POST" ||
      request.url !== "https://api.resend.com/emails"
    ) {
      throw new Error("Unexpected provider operation");
    }

    const key = request.headers.get("idempotency-key");
    const token = request.headers.get("authorization");

    const message = z
      .object({
        from: z.string(),
        to: z.array(z.string()).length(1),
        html: z.string(),
        text: z.string(),
        subject: z.string(),
      })
      .parse(await request.json());

    const draft =
      key ===
      "template-test-send/tenant_1/draft/00000000-0000-4000-8000-000000001234";

    if (
      !draft &&
      key !== "test-send/tenant_1/00000000-0000-4000-8000-000000001234"
    ) {
      throw new Error("Unexpected provider idempotency key");
    }

    const senders = new Map([
      ["Stored Sender <stored-from@example.com>", "Bearer re_stored_key"],
      ["Session Sender <session-from@example.com>", "Bearer re_session_key"],
      ["Sender <from@example.test>", "Bearer fixture"],
      ["From Team <from@example.com>", "Bearer re_stored_key"],
    ]);

    if (
      !token ||
      senders.get(message.from) !== token ||
      message.to[0] !==
        (token === "Bearer fixture"
          ? "recipient@example.test"
          : "recipient@example.com")
    ) {
      throw new Error("Unexpected provider envelope");
    }

    return answer(message);
  }

  return { answer, submit };
}

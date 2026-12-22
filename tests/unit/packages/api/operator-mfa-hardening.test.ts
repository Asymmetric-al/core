import { z } from "zod";
import { operatorRequests } from "./operator-request";
import type { Mock } from "vitest";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { GET as readHistory } from "../../../../packages/api/src/operator/history";
import {
  GET as readState,
  enrolPOST,
  removePOST,
  verifyPOST,
} from "../../../../packages/api/src/operator/mfa";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-admin");
});

afterAll(() => vi.unstubAllEnvs());

const OPERATOR = {
  id: "0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
  email: "owner@example.test",
};

const OPS = "ops.example.test";
const VISITOR = "198.51.100.7";

interface MfaState {
  user: typeof OPERATOR | null;
  listFactors: Mock;
  take: Mock;
}

const h = vi.hoisted((): MfaState => ({
  user: null,
  listFactors: vi.fn(),
  take: vi.fn(),
}));

const providerRequests = operatorRequests({
  user: OPERATOR,
  readUser: async () => ({ data: { user: h.user }, error: null }),
  factors: async () => {
    const answer = z
      .object({ data: z.object({ all: z.array(z.unknown()) }) })
      .parse(await h.listFactors());

    return answer.data.all;
  },
  verify: async ({ factorId, code }) => {
    if (factorId !== "f-1" || code !== "492039") {
      throw new Error("Unexpected operator verification");
    }

    return { error: null };
  },
});

const transport = vi.fn<typeof fetch>(async (input, init) => {
  const request = new Request(input, init);
  const response = await providerRequests.dispatch(request);

  if (response) {
    return response;
  }

  const url = new URL(request.url);

  if (
    url.origin !== process.env.NEXT_PUBLIC_SUPABASE_URL ||
    request.headers.get("authorization") !== "Bearer offline-admin"
  ) {
    throw new Error("Unexpected operator client");
  }

  switch (`${request.method} ${url.pathname}`) {
    case "POST /rest/v1/rpc/reserve_sign_in_attempt": {
      h.take(await request.json());

      return Response.json("w-1");
    }

    case "POST /rest/v1/rpc/settle_sign_in_attempt":
    case "POST /rest/v1/rpc/release_link_issuance_lease": {
      return Response.json(null);
    }

    case "POST /rest/v1/rpc/take_link_issuance_lease": {
      return Response.json("00000000-0000-4000-8000-000000000001");
    }

    case "GET /rest/v1/audit_logs": {
      if (url.searchParams.get("user_id") !== `eq.${OPERATOR.id}`) {
        throw new Error("Wrong operator");
      }

      return Response.json([]);
    }

    default: {
      throw new Error(`Unexpected operator call ${url.pathname}`);
    }
  }
});

function call(
  path: string,
  init: { host?: string; headers?: Record<string, string>; body?: string },
) {
  const host = init.host ?? OPS;

  return new Request(`https://${host}${path}`, {
    method: init.body === undefined ? "GET" : "POST",
    headers: {
      host,
      "content-type": "application/json",
      "x-forwarded-for": VISITOR,
      ...init.headers,
    },
    body: init.body,
  });
}

const HANDLERS = [
  [
    "state",
    (init: Parameters<typeof call>[1]) =>
      providerRequests.handle(readState)(call("/api/operator/mfa", init)),
  ],
  [
    "history",
    (init: Parameters<typeof call>[1]) =>
      providerRequests.handle(readHistory)(call("/api/operator/history", init)),
  ],
  [
    "enrol",
    (init: Parameters<typeof call>[1]) =>
      providerRequests.handle(enrolPOST)(
        call("/api/operator/mfa/enrol", { body: "{}", ...init }),
      ),
  ],
  [
    "verify",
    (init: Parameters<typeof call>[1]) =>
      providerRequests.handle(verifyPOST)(
        call("/api/operator/mfa/verify", {
          body: JSON.stringify({ factorId: "f-1", code: "492039" }),
          ...init,
        }),
      ),
  ],
  [
    "remove",
    (init: Parameters<typeof call>[1]) =>
      providerRequests.handle(removePOST)(
        call("/api/operator/mfa/remove", {
          body: JSON.stringify({ factorId: "f-1" }),
          ...init,
        }),
      ),
  ],
] as const;

beforeEach(() => {
  vi.stubEnv("SUPABASE_SECRET_KEY", undefined);
  h.user = OPERATOR;
  h.listFactors
    .mockReset()
    .mockResolvedValue({ data: { all: [] }, error: null });

  vi.stubGlobal("fetch", transport);
  vi.stubEnv("OPERATIONS_NAMES", OPS);
});

afterEach(async () => {
  try {
    await providerRequests.settle();
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }

  for (const result of transport.mock.settledResults) {
    if (result.type === "rejected") {
      throw new Error("Unexpected offline request", { cause: result.value });
    }
  }
});

describe("AL-2671 N6 PR 1 fix round 1, R7: the operator's second-factor routes", () => {
  it("(a) the code check counts in buckets of its own, never the sign-in route's", async () => {
    h.listFactors.mockResolvedValue({
      data: {
        all: [
          {
            id: "f-1",
            status: "verified",
            factor_type: "totp",
            created_at: "2026-12-01T00:00:00Z",
          },
        ],
      },
      error: null,
    });
    await HANDLERS[3][1]({});
    expect(h.take).toHaveBeenCalledWith({
      p_account: `operator-totp:${OPERATOR.id}`,
      p_address: `operator-totp:${VISITOR}`,
    });
  });

  it.each(HANDLERS)(
    "(b) %s answers 404 on a host that is not an operations name, reading no factor",
    async (_name, handler) => {
      const response = await handler({ host: "unlisted.example.test" });
      expect(response.status).toBe(404);
      expect(h.listFactors).not.toHaveBeenCalled();
      expect(h.take).not.toHaveBeenCalled();
    },
  );

  it.each(HANDLERS)(
    "(b) %s answers 404 to a request carrying the front's or a page scope's headers",
    async (_name, handler) => {
      const scopes: Record<string, string>[] = [
        { "x-asym-front-stamp": "v2.anything" },
        { "x-asym-tenant": "00000000-0000-0000-0000-000000000001" },
      ];

      for (const headers of scopes) {
        const response = await handler({ headers });
        expect(response.status, JSON.stringify(headers)).toBe(404);
      }

      expect(h.listFactors).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["verify", "/api/operator/mfa/verify", verifyPOST],
    ["remove", "/api/operator/mfa/remove", removePOST],
  ] as const)(
    "(b) %s reads the session before it judges the body: signed out answers 401, not 400",
    async (_name, path, handler) => {
      h.user = null;

      const response = await providerRequests.handle(handler)(
        call(path, { body: "not json" }),
      );

      expect(response.status).toBe(401);
    },
  );
});

import { readFileSync } from "node:fs";

import { assert, beforeEach, describe, expect, it, vi } from "vitest";

import {
  PayloadDatabaseConfigurationError,
  requirePayloadRuntimeSession,
} from "../../../apps/admin/src/cms/payload-database-config";
import {
  readAdminPayloadPoolVerdict,
  readPayloadPoolVerdict,
} from "../../../apps/admin/src/cms/payload-pool-verdict";

import type {
  PayloadDatabaseSessionClient,
  PayloadDatabaseSessionRoleRow,
} from "../../../apps/admin/src/cms/payload-database-config";
import type { PayloadSessionPool } from "../../../apps/admin/src/cms/payload-pool-verdict";

const getPayloadClient =
  vi.fn<() => Promise<{ db: { pool?: PayloadSessionPool } }>>();

vi.mock("../../../apps/admin/src/cms/get-payload", () => ({
  getPayloadClient: () => getPayloadClient(),
}));

function session(answer: PayloadDatabaseSessionClient["query"]) {
  return {
    query: vi.fn(answer),
    release: vi.fn(),
  };
}

const answering = (row: PayloadDatabaseSessionRoleRow) => () =>
  Promise.resolve({ rows: [row] });

const RUNTIME = { current_user: "cms_runtime", session_user: "cms_runtime" };
const OWNER = { current_user: "cms_owner", session_user: "cms_owner" };

async function messageOf(run: Promise<unknown>) {
  try {
    await run;

    return "";
  } catch (error) {
    assert.instanceOf(error, Error);

    return error.message;
  }
}

describe("the verdict on Payload's database pool, from a live connection (832)", () => {
  it("answers runtime once a checked-out connection ran the role check as cms_runtime, and returns it to the pool", async () => {
    const live = session(answering(RUNTIME));
    await expect(
      readPayloadPoolVerdict({ connect: async () => live }),
    ).resolves.toBe("runtime");
    expect(live.query).toHaveBeenCalledWith(
      "select current_user, session_user",
    );
    expect(live.release).toHaveBeenCalledWith();
  });

  it("answers refused for a connection that runs as another role, and destroys it", async () => {
    const live = session(answering(OWNER));
    await expect(
      readPayloadPoolVerdict({ connect: async () => live }),
    ).resolves.toBe("refused");
    expect(live.release).toHaveBeenCalledWith(true);
  });

  it("answers unchecked when the role query fails, and destroys the connection", async () => {
    const live = session(() => Promise.reject(new Error("reset")));
    await expect(
      readPayloadPoolVerdict({ connect: async () => live }),
    ).resolves.toBe("unchecked");
    expect(live.release).toHaveBeenCalledWith(true);
  });

  it("answers refused when the pool's own role check refused the new connection", async () => {
    const refusal = await requirePayloadRuntimeSession(
      session(answering(OWNER)),
    ).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(PayloadDatabaseConfigurationError);
    assert.instanceOf(refusal, PayloadDatabaseConfigurationError);
    await expect(
      readPayloadPoolVerdict({
        connect: () => Promise.reject(refusal),
      }),
    ).resolves.toBe("refused");
  });

  it("answers unavailable when the pool cannot check out a connection", async () => {
    await expect(
      readPayloadPoolVerdict({
        connect: () => Promise.reject(new Error("connect ECONNREFUSED")),
      }),
    ).resolves.toBe("unavailable");
  });
});

describe("the admin's verdict on Payload's own pool (832)", () => {
  beforeEach(() => {
    getPayloadClient.mockReset();
  });

  it("checks out a connection from the pool of the Payload client the admin serves with", async () => {
    const live = session(answering(RUNTIME));
    getPayloadClient.mockResolvedValue({
      db: { pool: { connect: async () => live } },
    });
    await expect(readAdminPayloadPoolVerdict()).resolves.toBe("runtime");
    expect(live.release).toHaveBeenCalledWith();
  });

  it.each([
    [
      "refused",
      () => messageOf(requirePayloadRuntimeSession(session(answering(OWNER)))),
    ],
    [
      "unchecked",
      () =>
        messageOf(
          requirePayloadRuntimeSession(
            session(() => Promise.reject(new Error("reset"))),
          ),
        ),
    ],
  ])(
    "answers %s when Payload could not start because its pool's role check refused",
    async (verdict, refusalMessage) => {
      const adapterError = new Error(
        `Error: cannot connect to Postgres: ${await refusalMessage()}`,
      );

      getPayloadClient.mockRejectedValue(
        new Error("Payload CMS could not initialize its database client.", {
          cause: adapterError,
        }),
      );
      await expect(readAdminPayloadPoolVerdict()).resolves.toBe(verdict);
    },
  );

  it.each([
    [
      "Payload could not start for another reason",
      () =>
        getPayloadClient.mockRejectedValue(new Error("ENOTFOUND db.example")),
    ],
    [
      "the client has no pool",
      () => getPayloadClient.mockResolvedValue({ db: {} }),
    ],
  ])("answers unavailable when %s", async (_case, arrange) => {
    arrange();
    await expect(readAdminPayloadPoolVerdict()).resolves.toBe("unavailable");
  });

  it("is the admin health route's pool check, and only the admin's", () => {
    const route = (app: string) =>
      readFileSync(`apps/${app}/app/api/health/migrations/route.ts`, "utf-8");

    expect(route("admin")).toContain(
      'createMigrationHealthRoute("admin", {\n  readCmsPool: readAdminPayloadPoolVerdict,\n})',
    );

    for (const app of ["donor", "missionary"]) {
      expect(route(app)).not.toContain("readCmsPool");
    }
  });
});

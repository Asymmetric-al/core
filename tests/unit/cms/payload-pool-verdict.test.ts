import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";

// eslint-disable-next-line no-restricted-imports -- AL-2671: The admin's Payload role check feeds the verdict under test.
import {
  PayloadDatabaseConfigurationError,
  requirePayloadRuntimeSession,
} from "../../../apps/admin/src/cms/payload-database-config";
// eslint-disable-next-line no-restricted-imports -- AL-2671: The admin's verdict on its Payload pool is the unit under test.
import {
  readAdminPayloadPoolVerdict,
  readPayloadPoolVerdict,
} from "../../../apps/admin/src/cms/payload-pool-verdict";

const getPayloadClient = vi.fn();

vi.mock("../../../apps/admin/src/cms/get-payload", () => ({
  getPayloadClient: () => getPayloadClient(),
}));

function session(answer: () => Promise<unknown>) {
  return {
    query: vi.fn(answer) as never,
    release: vi.fn(),
  };
}

const answering = (row: Record<string, unknown>) => () =>
  Promise.resolve({ rows: [row] });

const RUNTIME = { current_user: "cms_runtime", session_user: "cms_runtime" };
const OWNER = { current_user: "cms_owner", session_user: "cms_owner" };

async function messageOf(run: Promise<unknown>) {
  return run.then(
    () => "",
    (error: unknown) => (error as Error).message,
  );
}

describe("the verdict on Payload's database pool, from a live connection (832)", () => {
  it("answers runtime once a checked-out connection ran the role check as cms_runtime, and returns it to the pool", async () => {
    const live = session(answering(RUNTIME));
    expect(await readPayloadPoolVerdict({ connect: async () => live })).toBe(
      "runtime",
    );
    expect(live.query).toHaveBeenCalledWith(
      "select current_user, session_user",
    );
    expect(live.release).toHaveBeenCalledWith();
  });

  it("answers refused for a connection that runs as another role, and destroys it", async () => {
    const live = session(answering(OWNER));
    expect(await readPayloadPoolVerdict({ connect: async () => live })).toBe(
      "refused",
    );
    expect(live.release).toHaveBeenCalledWith(true);
  });

  it("answers unchecked when the role query fails, and destroys the connection", async () => {
    const live = session(() => Promise.reject(new Error("reset")));
    expect(await readPayloadPoolVerdict({ connect: async () => live })).toBe(
      "unchecked",
    );
    expect(live.release).toHaveBeenCalledWith(true);
  });

  it("answers refused when the pool's own role check refused the new connection", async () => {
    const refusal = await requirePayloadRuntimeSession(
      session(answering(OWNER)),
    ).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(PayloadDatabaseConfigurationError);
    expect(
      await readPayloadPoolVerdict({
        connect: () => Promise.reject(refusal),
      }),
    ).toBe("refused");
  });

  it("answers unavailable when the pool cannot check out a connection", async () => {
    expect(
      await readPayloadPoolVerdict({
        connect: () => Promise.reject(new Error("connect ECONNREFUSED")),
      }),
    ).toBe("unavailable");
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
    expect(await readAdminPayloadPoolVerdict()).toBe("runtime");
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
      expect(await readAdminPayloadPoolVerdict()).toBe(verdict);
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
    expect(await readAdminPayloadPoolVerdict()).toBe("unavailable");
  });

  it("is the admin health route's pool check, and only the admin's", () => {
    const route = (app: string) =>
      readFileSync(`apps/${app}/app/api/health/migrations/route.ts`, "utf8");
    expect(route("admin")).toContain(
      'createMigrationHealthRoute("admin", {\n  readCmsPool: readAdminPayloadPoolVerdict,\n})',
    );
    for (const app of ["donor", "missionary"])
      expect(route(app)).not.toContain("readCmsPool");
  });
});

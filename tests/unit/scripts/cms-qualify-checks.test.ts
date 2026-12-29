import { afterEach, describe, expect, it, vi } from "vitest";

import {
  cmsNameCollisions,
  judgeLedgerKey,
  judgePoolingProbe,
  judgeSuppliedMediaIds,
  poolingPlan,
  summarizeQualification,
} from "../../../scripts/cms/lib/qualify-checks.mjs";
import { startTransactionPooler } from "../../../scripts/cms/lib/transaction-pooler.mjs";

const DIRECT = "postgresql://cms_runtime:pw@127.0.0.1:25760/qualify_x";

describe("Payload table and enum names after migration", () => {
  const pages = { schema: "cms", kind: "table", name: "pages" };
  const status = { schema: "cms", kind: "enum", name: "page_status" };

  it("reports every other schema sharing a name with the CMS", () => {
    const table = { ...pages, schema: "public" };
    const enumeration = { ...status, schema: "private" };

    expect(cmsNameCollisions([table, status, pages, enumeration])).toEqual([
      table,
      enumeration,
    ]);
  });

  it("allows a name shared only outside the CMS", () => {
    expect(
      cmsNameCollisions([
        pages,
        status,
        { schema: "private", kind: "table", name: "accounts" },
        { schema: "public", kind: "table", name: "accounts" },
      ]),
    ).toEqual([]);
  });
});

describe("cms:qualify's pooling check (plan 6.7 and 9.3; WP6 rest, pull request 2)", () => {
  it("is SKIPPED, never PASS, when no pooler address is given: the run is on direct Postgres", () => {
    expect(poolingPlan({ poolerUrl: undefined, directUrl: DIRECT })).toEqual({
      kind: "skipped",
      reason:
        "no pooler address (PAYLOAD_QUALIFICATION_POOLER_URL): the run is on direct Postgres",
    });
    expect(poolingPlan({ poolerUrl: "  ", directUrl: DIRECT }).kind).toBe(
      "skipped",
    );
  });

  it("is SKIPPED when the pooler address is the direct server itself", () => {
    expect(
      poolingPlan({
        poolerUrl: "postgresql://other:pw@127.0.0.1:25760/elsewhere",
        directUrl: DIRECT,
      }).kind,
    ).toBe("skipped");
  });

  it.each([
    ["localhost", "127.0.0.1"],
    ["127.0.0.1", "localhost"],
    ["[::1]", "localhost"],
    ["LOCALHOST", "127.0.0.1"],
  ])(
    "is SKIPPED, the pooler not tested, when the pooler address names the direct server under another loopback name (%s for %s; fix round F11)",
    (poolerHost, directHost) => {
      const plan = poolingPlan({
        poolerUrl: `postgresql://cms_runtime.ref:pw@${poolerHost}:25760/postgres`,
        directUrl: `postgresql://cms_runtime:pw@${directHost}:25760/qualify_x`,
      });

      expect(plan).toEqual({
        kind: "skipped",
        reason:
          "the pooler address names the direct server: the pooler was not tested",
      });
    },
  );

  it("runs on a pooler address that differs from the direct server", () => {
    expect(
      poolingPlan({
        poolerUrl: "postgresql://cms_runtime.ref:pw@127.0.0.1:34159/postgres",
        directUrl: DIRECT,
      }),
    ).toEqual({
      kind: "run",
      url: "postgresql://cms_runtime.ref:pw@127.0.0.1:34159/postgres",
    });
  });

  const saved = (id: string) => ({
    id,
    written: id,
    status: 200,
    stored: id,
    versions: 2,
    latest: 1,
    autosave: true,
  });

  const winner = { id: "race", written: "Ana", status: 200 };

  const stale = {
    id: "race",
    written: "Ben",
    status: 409,
    code: "stale_document",
  };

  const race = {
    ...saved("race"),
    contended: true,
    answers: [winner, stale],
    stored: "Ana",
  };

  const pages = Array.from({ length: 8 }, (_, index) => saved(String(index)));
  const probe = { pages, race, sharedServer: true };

  const changedPage = (change: Partial<ReturnType<typeof saved>>) => ({
    pages: [{ ...saved("0"), ...change }, ...pages.slice(1)],
  });

  it("passes eight independent autosaves and either winner of the same-page race", () => {
    expect(judgePoolingProbe(probe)).toBe(true);
    expect(
      judgePoolingProbe({
        ...probe,
        race: {
          ...race,
          answers: [
            { ...stale, written: "Ana" },
            { ...winner, written: "Ben" },
          ],
          stored: "Ben",
        },
      }),
    ).toBe(true);
  });

  it.each([
    [
      "an ordinary draft probe returned only counts and titles",
      {
        pages: pages.map(({ id, written, stored, versions }) => ({
          id,
          written,
          stored,
          versions,
        })),
        errors: [],
        race: undefined,
      },
    ],
    ["a save was refused", changedPage({ status: 500 })],
    ["a page holds another page's save", changedPage({ stored: "1" })],
    ["a save left no version", changedPage({ versions: 1 })],
    ["a draft was saved without autosave", changedPage({ autosave: false })],
    ["two versions are latest", changedPage({ latest: 2 })],
    ["no version is latest", changedPage({ latest: 0 })],
    ["one page was repeated", changedPage({ id: "1" })],
    ["one page was omitted", { pages: pages.slice(1) }],
    ["nothing was saved", { pages: [] }],
    ["the race did not run", { race: undefined }],
    ["the saves never overlapped", { race: { ...race, contended: false } }],
    [
      "the editors wrote to different pages",
      { race: { ...race, answers: [winner, { ...stale, id: "other" }] } },
    ],
    [
      "the competing edits were identical",
      {
        race: {
          ...race,
          answers: [winner, { ...stale, written: winner.written }],
        },
      },
    ],
    [
      "both saves won",
      { race: { ...race, answers: [winner, { ...winner, written: "Ben" }] } },
    ],
    [
      "both saves lost",
      { race: { ...race, answers: [{ ...stale, written: "Ana" }, stale] } },
    ],
    [
      "the conflict was unrelated to stale text",
      { race: { ...race, answers: [winner, { ...stale, code: "other" }] } },
    ],
    ["the loser overwrote the winner", { race: { ...race, stored: "Ben" } }],
    ["the race left two latest versions", { race: { ...race, latest: 2 } }],
    [
      "the winner saved an ordinary draft",
      { race: { ...race, autosave: false } },
    ],
    [
      "two open clients never shared a server connection: session mode, or no pooler (FR-66a)",
      { sharedServer: false },
    ],
    ["nobody looked for a shared connection", { sharedServer: undefined }],
  ])("answers FAIL when %s", (_label, change) => {
    expect(judgePoolingProbe({ ...probe, ...change })).toBe(false);
  });

  it("answers FAIL when the probe gave no result", () => {
    expect(judgePoolingProbe(null)).toBe(false);
  });

  it("counts SKIPPED apart: it neither fails the run nor counts as a pass", () => {
    expect(
      summarizeQualification([
        { name: "a", outcome: "PASS" },
        { name: "pooling", outcome: "SKIPPED" },
      ]),
    ).toEqual({ passed: 1, failed: 0, skipped: 1, exitCode: 0 });
    expect(
      summarizeQualification([{ name: "pooling", outcome: "SKIPPED" }]),
    ).toEqual({ passed: 0, failed: 0, skipped: 1, exitCode: 1 });
    expect(
      summarizeQualification([
        { name: "a", outcome: "PASS" },
        { name: "b", outcome: "FAIL" },
      ]).exitCode,
    ).toBe(1);
  });

  it("fails a run that allows no skip when a check was SKIPPED, however many passed (FR-66a)", () => {
    const passed = { name: "a", outcome: "PASS" };
    const skipped = { name: "pooling", outcome: "SKIPPED" };

    expect(
      summarizeQualification([passed, passed, skipped], { allowSkips: false }),
    ).toEqual({ passed: 2, failed: 0, skipped: 1, exitCode: 1 });
    expect(
      summarizeQualification([passed, passed], { allowSkips: false }).exitCode,
    ).toBe(0);
  });
});

describe("cms:qualify's own transaction-mode pooler (FR-66a)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("says PgBouncer could not start when it is not installed", async () => {
    vi.stubEnv("PATH", "/nonexistent");

    await expect(
      startTransactionPooler({
        server: new URL(DIRECT),
        login: { role: "cms_runtime", password: "pw" },
      }),
    ).rejects.toThrow(/PgBouncer did not start: .*ENOENT/);
  });
});

describe("cms:qualify's media record with a supplied id and no upload (plan 6.7)", () => {
  const proof = {
    servicePortKept: true,
    restCreateStatus: 403,
    actorCreateRefused: true,
    pageCreateDiscardedId: true,
  };

  it("passes when the service port keeps the id, REST and the actor port are refused, and a page create discards its id", () => {
    expect(judgeSuppliedMediaIds(proof)).toBe(true);
  });

  it.each([
    ["the service port", { servicePortKept: false }],
    ["REST", { restCreateStatus: 201 }],
    ["the actor port", { actorCreateRefused: false }],
    ["a page create", { pageCreateDiscardedId: false }],
  ])("fails when %s does otherwise", (_label, change) => {
    expect(judgeSuppliedMediaIds({ ...proof, ...change })).toBe(false);
  });

  it("fails with no proof", () => {
    expect(judgeSuppliedMediaIds(undefined)).toBe(false);
  });
});

describe("cms:qualify's migration ledger keyed by UUID (2b Q3)", () => {
  it("passes a uuid id with no payload_migrations_id_seq", () => {
    expect(judgeLedgerKey({ idType: "uuid", sequence: null })).toBe(true);
  });

  it("fails a serial ledger or a sequence left behind", () => {
    expect(
      judgeLedgerKey({
        idType: "integer",
        sequence: "cms.payload_migrations_id_seq",
      }),
    ).toBe(false);
    expect(
      judgeLedgerKey({
        idType: "uuid",
        sequence: "cms.payload_migrations_id_seq",
      }),
    ).toBe(false);
    expect(judgeLedgerKey(null)).toBe(false);
  });
});

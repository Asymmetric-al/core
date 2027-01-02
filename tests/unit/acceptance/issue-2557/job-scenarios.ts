import { randomUUID } from "node:crypto";

import type { Database, JsonObject } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { PersonAnswer } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { runDispatchRecoveryScan } from "../../../../packages/api/src/workflows/recovery";
import { recordedTelemetry } from "../issue-2545/harness";
import {
  claimArgs,
  completeArgs,
  dataOf,
  deliver,
  drain,
  LEASE_LOST,
  recover,
} from "../issue-2547/harness";
import type {
  outbox,
  SentEvent,
  World as WorkflowWorld,
} from "../issue-2547/harness";
import { change, REGISTRY } from "../issue-2552/harness";
import { FILE, pressConfirm, saved, stage, toReview, turnOn } from "./harness";
import type { Stage, World } from "./harness";

const CHUNK_ROWS = 100;
const LAST_ATTEMPT = 4;

const HEADER = "First name,Last Name,Email,Shoe size";

export const peopleFile = (count: number, header = HEADER) =>
  [
    header,
    ...Array.from(
      { length: count },
      (_value, index) => `Ana${index + 1},Reyes,ana${index + 1}@example.org,38`,
    ),
  ].join("\n");

const listed = z.string().transform((filter) => {
  const [operator, ...rest] = filter.split(".");

  const values = rest
    .join(".")
    .replace(/^\((.*)\)$/, "$1")
    .split(",");

  return { operator, values };
});

const scanClient = (work: WorkflowWorld) =>
  createClient<Database>("http://127.0.0.1:54321", "test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const { pathname, searchParams } = new URL(request.url);
        const name = pathname.split("/").at(-1) ?? "";

        if (pathname.includes("/rpc/")) {
          const answer = await work.rpc(
            name,
            z.record(z.string(), z.json()).parse(await request.json()),
          );

          return "code" in answer
            ? Response.json(answer, { status: 400 })
            : Response.json(answer.data);
        }

        if (request.method !== "GET") {
          throw new Error(`Unexpected request ${request.method} ${pathname}`);
        }

        const rows =
          name === "workflow_dispatch_requests" ? await work.requests() : [];

        const wanted = (column: string) =>
          listed.safeParse(searchParams.get(column)).data;

        const status = wanted("status");
        const id = wanted("id");
        const workflow = wanted("workflow_name");

        const due = rows.filter(
          (row) =>
            (status === undefined || status.values.includes(row.status)) &&
            (id === undefined || id.values.includes(row.id)) &&
            (workflow === undefined ||
              workflow.values.includes(row.workflow_name) ===
                (workflow.operator === "eq")),
        );

        return Response.json(
          request.headers.get("accept")?.includes("vnd.pgrst.object") === true
            ? due[0]
            : due,
        );
      },
    },
  });

export const scan = async (
  { work }: World,
  { dispatcher }: ReturnType<typeof outbox>,
) => await runDispatchRecoveryScan({ client: scanClient(work), dispatcher });

export const recoverImport = async (
  world: World,
  box: ReturnType<typeof outbox>,
) => {
  await scan(world, box);
  await world.work.expireLeases();
  await recover(world.work, box);
};

export async function confirmedImport(
  world: World,
  content: string = FILE,
  headerRow = 2,
  prepare?: (s: Stage) => void,
) {
  const s = stage(world);
  prepare?.(s);
  const box = s.planBox;
  const telemetry = recordedTelemetry();
  const reviewed = await toReview(s, content, headerRow);

  const job = createPeopleImportJob({
    owners: s.owners,
    access: s.ports.access,
    registry: REGISTRY,
    telemetry: telemetry.ports,
  });

  const confirmed = await pressConfirm(s, reviewed.id);

  if (confirmed.outcome === "refused") {
    throw new Error(confirmed.code);
  }

  const { id } = confirmed.import;

  return {
    ...s,
    box,
    confirmed,
    id,
    job,
    telemetry,
    start: async () => {
      if (confirmed.job === undefined) {
        throw new Error("Confirm gave no job");
      }

      return await sendJob(confirmed.job, box.dispatcher);
    },
    view: async () => await s.queries.readImport(s.caller(), id),
    drain: async (work: WorkflowWorld = world.work) =>
      await drain(work, job, box),
    run: async (event: SentEvent, attempt = 0) =>
      await deliver(world.work, job, box, event, attempt),
    recover: async () => {
      await recoverImport(world, box);
    },
    scan: async () => await scan(world, box),
  };
}

export type Confirmed = Awaited<ReturnType<typeof confirmedImport>>;

export const nextEvent = ({ box }: Pick<Confirmed, "box">): SentEvent => {
  const event = box.events.shift();

  if (event === undefined) {
    throw new Error("No event was sent");
  }

  return event;
};

export const failingOnce = (
  world: WorkflowWorld,
  name: string,
  when: "before" | "after",
): WorkflowWorld => {
  const left = [name];

  return {
    ...world,
    rpc: async (called, args) => {
      if (called !== left[0]) {
        return await world.rpc(called, args);
      }

      left.pop();

      if (when === "after") {
        await world.rpc(called, args);
      }

      return { code: "08006", message: "connection lost" };
    },
  };
};

const added = (row: number, id: string = randomUUID()): JsonObject => ({
  row_number: row,
  outcome: "added",
  reason_code: null,
  added_record_id: id,
});

export const recordArgs = (
  requestId: string,
  token: number,
  outcomes: readonly JsonObject[],
): JsonObject => ({
  p_dispatch_request_id: requestId,
  p_fencing_token: token,
  p_outcomes: [...outcomes],
});

export function describeImportJob(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let world: World;

    beforeEach(async () => {
      world = await makeWorld();
      await turnOn(world);
      await turnOn(world, world.B);
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });

    const requestOf = async (importId: string, chunk = 1) => {
      const requests = await world.work.requests();

      return z
        .object({ id: z.string() })
        .parse(
          requests.find(
            ({ subject_id: subject, subject_type: type, context }) =>
              type === "import" &&
              subject === importId &&
              context.chunk === chunk,
          ),
        ).id;
    };

    const claimOf = async (request: string) =>
      z.object({ fencing_token: z.number() }).parse(
        dataOf(
          await world.work.rpc("claim_workflow_chunk", {
            ...claimArgs(world.A, request),
            p_chunk_size: CHUNK_ROWS,
          }),
        ),
      ).fencing_token;

    it("adds each person once through the owner, for the person who confirmed", async () => {
      const s = await confirmedImport(world);

      await expect(s.start()).resolves.toBe(true);
      await expect(s.drain()).resolves.toEqual([
        {
          outcome: "completed",
          replayed: false,
          result: { added: 3, notAdded: 0 },
          next: "none",
        },
      ]);

      const actingPerson = {
        tenantId: world.A,
        personId: world.personOf(world.A),
      };

      const dispatchRequestId = await requestOf(s.id);

      expect(s.asked).toEqual(
        [
          [
            3,
            [
              ["first_name", "Ana"],
              ["last_name", "Reyes"],
              ["email", "ana@example.org"],
            ],
          ],
          [
            4,
            [
              ["first_name", "Ben"],
              ["last_name", "Okoro"],
            ],
          ],
          [
            6,
            [
              ["first_name", "Cy"],
              ["last_name", "Lindqvist, Jr"],
              ["email", "cy@example.org"],
            ],
          ],
        ].map(([row, values]) => ({
          actingPerson,
          fence: { dispatchRequestId, fencingToken: 1, planRevision: 1 },
          identity: `import/${s.id}/row/${String(row)}`,
          origin: { kind: "import", importId: s.id, row },
          values: z
            .array(z.tuple([z.string(), z.string()]))
            .parse(values)
            .map(([field, value]) => ({ field, value })),
          restrictions: [],
          binding: undefined,
          separateFrom: [],
        })),
      );

      await expect(s.view()).resolves.toMatchObject({
        status: { code: "done", label: "Done" },
        outcomes: { written: 3, notWritten: 0 },
        notice: undefined,
      });

      const outcomes = await world.outcomes(s.id);

      expect(outcomes).toEqual(
        [3, 4, 6].map((row) => ({
          row_number: row,
          outcome: "added",
          reason_code: null,
          added_record_id: s.people.get(`${world.A}/import/${s.id}/row/${row}`),
          changed_record_id: null,
          left_out_fields: null,
        })),
      );
    });

    it("works in chunks of the profile's size, and counts each one on the import", async () => {
      const rows = CHUNK_ROWS * 2 + 5;
      const s = await confirmedImport(world, peopleFile(rows), 1);
      const written: number[] = [];
      const results = [];

      await s.start();

      while (s.box.events.length > 0) {
        results.push(await s.run(nextEvent(s)));
        const view = await s.view();
        written.push("outcomes" in view ? view.outcomes.written : -1);
      }

      expect(written).toEqual([CHUNK_ROWS, CHUNK_ROWS * 2, rows]);
      expect(results).toMatchObject([
        { outcome: "completed", result: { added: CHUNK_ROWS, notAdded: 0 } },
        { outcome: "completed", result: { added: CHUNK_ROWS, notAdded: 0 } },
        { outcome: "completed", result: { added: 5, notAdded: 0 } },
      ]);
      expect(s.asked.map(({ origin }) => origin.row)).toEqual(
        Array.from({ length: rows }, (_value, index) => index + 2),
      );

      const leases = await world.work.leases();

      expect(
        leases
          .filter(
            ({ subject_id: subject, subject_type: type }) =>
              type === "import" && subject === s.id,
          )
          .map(({ chunk_size: size, actor_id: actor }) => [size, actor]),
      ).toEqual(
        Array.from({ length: 3 }, () => [CHUNK_ROWS, world.personOf(world.A)]),
      );
      await expect(s.view()).resolves.toMatchObject({
        status: { code: "done" },
      });
    });

    it("starts a confirmed import that nobody sent, by the recovery scan", async () => {
      const s = await confirmedImport(world);
      s.box.state.down = true;

      await expect(s.start()).resolves.toBe(false);
      expect(s.box.events).toEqual([]);

      s.box.state.down = false;
      await expect(s.scan()).resolves.toMatchObject({ dispatched: 3 });
      await s.drain();

      await expect(s.view()).resolves.toMatchObject({
        status: { code: "done" },
      });
      expect(s.people.size).toBe(3);
    });

    it("gives a repeated Confirm the same request, and starts one job", async () => {
      const s = await confirmedImport(world);

      const seen = { expectedRevision: s.confirmed.import.revision - 1 };
      const again = await pressConfirm(s, s.id, seen);

      expect(again).toEqual({ ...s.confirmed, outcome: "existing" });

      await s.start();
      await s.start();
      await s.drain();

      await expect(pressConfirm(s, s.id, seen)).resolves.toMatchObject({
        outcome: "existing",
        import: { id: s.id, status: "done" },
      });
      expect(s.asked).toHaveLength(3);

      const requests = await world.work.requests();

      expect(
        requests.filter(({ subject_type: type }) => type === "import"),
      ).toHaveLength(1);
    });

    it("stores a safe code for a row the owner refuses, and then needs attention", async () => {
      const s = await confirmedImport(world);

      const answers = new Map<number, PersonAnswer>([
        [4, { outcome: "refused", code: "owner_refused" }],
        [
          6,
          z.custom<PersonAnswer>().parse({
            outcome: "refused",
            code: "Lindqvist is a duplicate",
          }),
        ],
      ]);

      s.answers.next = ({ origin }) => answers.get(origin.row);
      await s.start();
      await s.drain();

      await expect(s.view()).resolves.toMatchObject({
        status: { code: "needs_attention", label: "Needs attention" },
        outcomes: { written: 1, notWritten: 2 },
      });

      const outcomes = await world.outcomes(s.id);

      expect(outcomes.map(({ reason_code: code }) => code)).toEqual([
        null,
        "owner_refused",
        "changed_since_check",
      ]);
    });

    it("shows the outcome of each row on the import, page by page", async () => {
      const s = await confirmedImport(world, peopleFile(130), 1);

      s.answers.next = ({ origin }) =>
        origin.row === 3
          ? { outcome: "refused", code: "changed_since_check" }
          : undefined;

      const read = async (outcome: string, afterRow = 0) =>
        await s.queries.readOutcomes(s.caller(), {
          importId: s.id,
          outcome,
          afterRow,
        });

      await expect(read("not_added")).resolves.toEqual({
        outcome: "found",
        rows: [],
        nextAfterRow: undefined,
        notOpen: undefined,
      });
      await s.start();
      await s.drain();

      await expect(read("not_added")).resolves.toEqual({
        outcome: "found",
        rows: [
          {
            row: 3,
            happened:
              "Something changed after the check, so this row wasn't added.",
            nextStep: "Start a new import with the rows that weren't added.",
            notes: [],
          },
        ],
        nextAfterRow: undefined,
        notOpen: undefined,
      });

      const first = z
        .object({ rows: z.array(z.json()), nextAfterRow: z.int() })
        .parse(await read("added"));

      expect(first.rows).toHaveLength(100);
      expect(first.rows[0]).toEqual({ row: 2, happened: "Added", notes: [] });
      expect(first.rows[1]).toEqual({ row: 4, happened: "Added", notes: [] });

      await expect(read("added", first.nextAfterRow)).resolves.toMatchObject({
        rows: { length: 29 },
        nextAfterRow: undefined,
      });

      await expect(
        s.queries.readOutcomes(s.caller(world.B), {
          importId: s.id,
          outcome: "added",
        }),
      ).resolves.toEqual({ outcome: "refused", code: "import_not_found" });
      await expect(read("anything")).resolves.toEqual({
        outcome: "refused",
        code: "request_refused",
      });
      s.take("imports.view");
      s.take("imports.prepare");
      await expect(read("added")).resolves.toEqual({
        outcome: "refused",
        code: "access_refused",
      });
    });

    it("tries the chunk again when the owner is down, and gives the row no outcome", async () => {
      const s = await confirmedImport(world);

      s.answers.next = ({ origin }) => {
        if (origin.row === 4) {
          throw new Error("The owner is down");
        }
      };

      await s.start();
      const event = nextEvent(s);

      await expect(s.run(event)).rejects.toThrow("unexpected_failure");
      await expect(world.outcomes(s.id)).resolves.toMatchObject([
        { row_number: 3, outcome: "added" },
      ]);
      await expect(s.view()).resolves.toMatchObject({
        status: { code: "importing" },
        outcomes: { written: 1, notWritten: 0 },
      });

      s.answers.next = undefined;
      await s.recover();
      await expect(s.drain()).resolves.toMatchObject([
        { outcome: "completed", result: { added: 3, notAdded: 0 } },
      ]);

      expect(s.asked.map(({ origin }) => origin.row)).toEqual([3, 4, 4, 6]);
      await expect(s.view()).resolves.toMatchObject({
        status: { code: "done" },
        outcomes: { written: 3, notWritten: 0 },
      });
    });

    it.each(["before", "after"] as const)(
      "creates nobody twice when the connection is lost %s the outcomes are stored",
      async (when) => {
        const s = await confirmedImport(world);
        await s.start();
        const broken = failingOnce(world.work, "record_import_outcomes", when);

        await expect(s.drain(broken)).rejects.toThrow("unexpected_failure");
        expect(s.people.size).toBe(3);

        await s.recover();
        await s.drain();

        expect(s.people.size).toBe(3);
        expect(s.asked).toHaveLength(when === "before" ? 6 : 3);

        const outcomes = await world.outcomes(s.id);

        expect(outcomes.map((row) => row.added_record_id)).toEqual([
          ...s.people.values(),
        ]);
        await expect(s.view()).resolves.toMatchObject({
          status: { code: "done" },
          outcomes: { written: 3, notWritten: 0 },
        });
      },
    );

    it("completes a chunk whose completion was lost after the import had ended", async () => {
      const s = await confirmedImport(world);
      await s.start();

      await expect(
        s.drain(failingOnce(world.work, "complete_workflow_chunk", "before")),
      ).rejects.toThrow("complete_workflow_chunk_failed");
      await expect(s.view()).resolves.toMatchObject({
        status: { code: "done" },
      });

      await s.recover();

      await expect(s.drain()).resolves.toMatchObject([
        { outcome: "completed", result: { added: 3, notAdded: 0 } },
      ]);
      expect(s.asked).toHaveLength(3);
      expect(
        s.telemetry
          .lines()
          .filter(([name]) => name === "[imports-migration] progress_recorded"),
      ).toHaveLength(1);
    });

    it.each([false, true])(
      "cannot finish an active import without its plan even when empty is %s",
      async (empty) => {
        const s = await confirmedImport(world);
        await s.start();

        const missingPlan: WorkflowWorld = {
          ...world.work,
          rpc: async (name, args) => {
            const answer = await world.work.rpc(name, args);

            if (name !== "read_import_chunk") {
              return answer;
            }

            const chunk = z.record(z.string(), z.json()).parse(dataOf(answer));

            return {
              data: { ...chunk, use: null, rows: empty ? [] : chunk.rows },
            };
          },
        };

        await expect(s.drain(missingPlan)).rejects.toThrow("request_refused");
        expect(s.asked).toEqual([]);
        await expect(world.outcomes(s.id)).resolves.toEqual([]);
        await expect(s.view()).resolves.toMatchObject({
          status: { code: "importing" },
        });
      },
    );

    it("changes nothing when a finished chunk is delivered again", async () => {
      const s = await confirmedImport(world);
      await s.start();
      const event = nextEvent(s);
      await s.run(event);
      const before = await world.outcomes(s.id);

      await expect(s.run(event)).resolves.toMatchObject({
        outcome: "completed",
        replayed: true,
      });
      expect(s.asked).toHaveLength(3);
      await expect(world.outcomes(s.id)).resolves.toEqual(before);
    });

    it("lets a holder that lost its lease store no outcome", async () => {
      const s = await confirmedImport(world);
      await s.start();
      const event = nextEvent(s);
      const request = await requestOf(s.id);
      const lost: string[] = [];

      const slow: WorkflowWorld = {
        ...world.work,
        rpc: async (name, args) => {
          if (name === "record_import_outcomes" && lost.length === 0) {
            lost.push(name);
            await world.work.expireLeases();
            await world.work.rpc(
              "claim_workflow_chunk",
              claimArgs(world.A, request),
            );
          }

          return await world.work.rpc(name, args);
        },
      };

      await expect(deliver(slow, s.job, s.box, event)).resolves.toEqual({
        outcome: "lease_lost",
      });
      await expect(world.outcomes(s.id)).resolves.toEqual([]);

      await s.recover();
      await s.drain();

      expect(s.people.size).toBe(3);
      await expect(s.view()).resolves.toMatchObject({
        status: { code: "done" },
      });
    });

    it("renews its lease while the owner is slow", async () => {
      const s = await confirmedImport(world);
      await s.start();
      const calls: string[] = [];

      const seen: WorkflowWorld = {
        ...world.work,
        rpc: async (name, args) => {
          calls.push(name);

          return await world.work.rpc(name, args);
        },
      };

      const now = Date.now();
      const clock = vi.spyOn(Date, "now");

      s.answers.next = ({ origin }) => {
        if (origin.row === 3) {
          clock.mockReturnValue(now + 61_000);
        }
      };

      await s.drain(seen);

      expect(calls.filter((name) => name === "renew_workflow_chunk")).toEqual([
        "renew_workflow_chunk",
      ]);
      expect(s.asked).toHaveLength(3);
    });

    it("takes outcomes only for the rows of its own chunk of the confirmed plan, once they were handed out", async () => {
      const s = await confirmedImport(world, peopleFile(CHUNK_ROWS + 1), 1);

      const request = await requestOf(s.id);
      const token = await claimOf(request);

      const record = async (outcomes: readonly JsonObject[], fence = token) =>
        await world.work.rpc(
          "record_import_outcomes",
          recordArgs(request, fence, outcomes),
        );

      await expect(record([added(2)])).resolves.toMatchObject({
        code: "22023",
      });
      dataOf(
        await world.work.rpc("read_import_chunk", {
          p_dispatch_request_id: request,
          p_fencing_token: token,
        }),
      );

      for (const row of [1, CHUNK_ROWS + 2, 5000]) {
        await expect(record([added(2), added(row)])).resolves.toMatchObject({
          code: "22023",
        });
      }

      await expect(record([added(2)], token + 1)).resolves.toMatchObject(
        LEASE_LOST,
      );
      await expect(world.outcomes(s.id)).resolves.toEqual([]);

      const first = randomUUID();

      await expect(record([added(2, first)])).resolves.toMatchObject({
        data: { status: "importing", written_count: 1 },
      });
      await expect(record([added(2)])).resolves.toMatchObject({
        data: { status: "importing", written_count: 1 },
      });
      await expect(
        record([
          {
            row_number: 2,
            outcome: "not_added",
            reason_code: "changed_since_check",
            added_record_id: null,
          },
        ]),
      ).resolves.toMatchObject({
        data: { chunk_counts: { added: 1, not_added: 0 } },
      });
      await expect(world.outcomes(s.id)).resolves.toMatchObject([
        { row_number: 2, added_record_id: first },
      ]);

      dataOf(
        await world.work.rpc(
          "complete_workflow_chunk",
          completeArgs(world.A, request, token, { added: 1 }, true),
        ),
      );
      await expect(record([added(3)])).resolves.toMatchObject(LEASE_LOST);

      const next = await requestOf(s.id, 2);

      const given = dataOf(
        await world.work.rpc("read_import_chunk", {
          p_dispatch_request_id: next,
          p_fencing_token: await claimOf(next),
        }),
      );

      expect(given).toMatchObject({ rows: [{ ordinal: CHUNK_ROWS + 2 }] });
    });

    it("takes no outcome for a row of the chunk before its own", async () => {
      const s = await confirmedImport(world, peopleFile(CHUNK_ROWS + 1), 1);
      await s.start();
      await s.run(nextEvent(s));

      const request = await requestOf(s.id, 2);
      const token = await claimOf(request);

      dataOf(
        await world.work.rpc("read_import_chunk", {
          p_dispatch_request_id: request,
          p_fencing_token: token,
        }),
      );

      const before = await world.outcomes(s.id);
      const own = added(CHUNK_ROWS + 2);

      const record = async (outcomes: readonly JsonObject[]) =>
        await world.work.rpc(
          "record_import_outcomes",
          recordArgs(request, token, outcomes),
        );

      await expect(record([own, added(2)])).resolves.toMatchObject({
        code: "22023",
      });
      await expect(world.outcomes(s.id)).resolves.toEqual(before);
      await expect(record([own])).resolves.toMatchObject({
        data: { written_count: CHUNK_ROWS + 1 },
      });
    });

    it("stops before the next chunk when the person may no longer import", async () => {
      const s = await confirmedImport(world, peopleFile(CHUNK_ROWS + 1), 1);
      await s.start();
      await s.run(nextEvent(s));
      s.take("imports.run");

      await expect(s.drain()).resolves.toEqual([
        {
          outcome: "stopped",
          reason: "authority_lost",
          actorId: world.personOf(world.A),
        },
      ]);
      expect(s.asked).toHaveLength(CHUNK_ROWS);
      await expect(s.view()).resolves.toMatchObject({
        status: { code: "needs_attention" },
        outcomes: { written: CHUNK_ROWS, notWritten: 0 },
      });
    });

    it("stops before the next chunk when the kind is switched off", async () => {
      const s = await confirmedImport(world, peopleFile(CHUNK_ROWS + 1), 1);
      await s.start();
      await s.run(nextEvent(s));
      await change(world, world.A, "people_import", false);

      await expect(s.drain()).resolves.toEqual([
        { outcome: "stopped", reason: "not_switched_on" },
      ]);
      expect(s.asked).toHaveLength(CHUNK_ROWS);
    });

    it("waits, and adds nobody, while the owner has no adapter", async () => {
      const s = await confirmedImport(world);
      await s.start();

      const job = createPeopleImportJob({
        access: s.ports.access,
        registry: REGISTRY,
      });

      await expect(
        deliver(world.work, job, s.box, nextEvent(s), LAST_ATTEMPT),
      ).resolves.toEqual({ outcome: "paused" });

      await s.recover();
      await s.drain();

      await expect(s.view()).resolves.toMatchObject({
        status: { code: "done" },
      });
    });

    describe("a file whose name, headers and cells carry a marker", () => {
      const MARKER = "Zanzibar";

      const content = [
        `${MARKER}-first,${MARKER}-last,${MARKER}-mail`,
        `${MARKER}Ana,${MARKER}Reyes,${MARKER}@example.org`,
        `${MARKER}Ben,${MARKER}Okoro,`,
        `${MARKER}Cy,${MARKER}Lind,`,
      ].join("\n");

      const FIELDS = ["first", "last", "mail"].map((part, index) => ({
        key: ["first_name", "last_name", "email"][index] ?? "",
        label: `${MARKER}-${part}`,
        cardinality: "single" as const,
        kind: "text" as const,
        required: index < 2,
      }));

      it("leaves it in no payload, log, trace, error or answer of the job", async () => {
        const telemetry = recordedTelemetry();
        const s = stage(world);
        s.offer(FIELDS);
        const box = s.planBox;
        const answers: unknown[] = [];
        const thrown: unknown[] = [];

        const reviewed = await toReview(s, content, 1, [
          { column: 1, field: "first_name" },
          { column: 2, field: "last_name" },
          { column: 3, field: "email" },
        ]);

        const job = createPeopleImportJob({
          owners: s.owners,
          access: s.ports.access,
          registry: REGISTRY,
          telemetry: telemetry.ports,
        });

        const confirmed = await pressConfirm(s, reviewed.id);

        if (confirmed.outcome === "refused" || confirmed.job === undefined) {
          throw new Error("not confirmed");
        }

        await sendJob(confirmed.job, box.dispatcher);
        const sent = structuredClone(box.events);

        s.answers.next = ({ origin, values }) => {
          if (origin.row === 3) {
            throw new Error(
              `${values.map(({ value }) => value).join(",")} is down`,
            );
          }

          return origin.row === 4
            ? z
                .custom<PersonAnswer>()
                .parse({ outcome: "refused", code: `${MARKER} exists` })
            : undefined;
        };

        try {
          await drain(world.work, job, box);
        } catch (error) {
          thrown.push(error);
        }

        s.answers.next = ({ origin }) =>
          origin.row === 4
            ? z
                .custom<PersonAnswer>()
                .parse({ outcome: "refused", code: `${MARKER} exists` })
            : undefined;

        await scan(world, box);
        await world.work.expireLeases();
        await recover(world.work, box);
        sent.push(...structuredClone(box.events));
        answers.push(await drain(world.work, job, box));

        expect(thrown).toHaveLength(1);
        expect(JSON.stringify(s.asked)).toContain(MARKER);
        expect(saved(confirmed).id).toBe(reviewed.id);

        const captured = JSON.stringify([
          sent,
          answers,
          telemetry.emitted,
          thrown.map((error) =>
            error instanceof Error
              ? [error.name, error.message, error.stack, String(error.cause)]
              : error,
          ),
          await world.work.requests(),
          await world.work.leases(),
          await world.outcomes(reviewed.id),
        ]);

        expect(captured).toContain(reviewed.id);
        expect(telemetry.lines().length).toBeGreaterThan(1);
        expect(captured).not.toContain(MARKER);
        expect(captured).not.toContain("people of may");
      });
    });

    it("calls no outbox, notification or automation, and reaches nothing outside", async () => {
      const s = await confirmedImport(world);
      const called = new Set<string>();

      const outside = vi.fn(() => {
        throw new Error("An import reaches nothing outside");
      });

      vi.stubGlobal("fetch", outside);
      await s.start();

      await s.drain({
        ...world.work,
        rpc: async (name, args) => {
          called.add(name);

          return await world.work.rpc(name, args);
        },
        create: async () => {
          throw new Error("An import stores no other request");
        },
      });

      expect([...called].toSorted()).toEqual([
        "claim_workflow_chunk",
        "complete_workflow_chunk",
        "read_import_chunk",
        "read_import_chunk_sources",
        "read_import_job",
        "read_import_unfiled_duplicates",
        "read_job_imports_switches",
        "read_waiting_import",
        "record_import_outcomes",
      ]);
      expect(outside).not.toHaveBeenCalled();
      expect(s.asked.every(({ origin }) => origin.kind === "import")).toBe(
        true,
      );
      await expect(s.view()).resolves.toMatchObject({
        status: { code: "done" },
      });
    });
  });
}

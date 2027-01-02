import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { clearanceIds, grantId, seedClearance } from "./harness";
import { photoCalls } from "./photo-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  backendPid,
  waitsOn,
  waitsOrSettles,
} from "../issue-2678/harness";
import { copyOfDatabase } from "../shared/database-copy";
import { readRows } from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2687 WP14: opening a real photo while access or the photo changes (committed, on a copy of the database)",
  () => {
    const id = clearanceIds();
    let drop = async () => {};
    let first: Client;
    let second: Client;
    let observer: Client;
    let waiter: number;
    let holder: number;
    let asset: string;

    beforeAll(async () => {
      const copy = await copyOfDatabase();
      ({ drop } = copy);
      first = new Client({ connectionString: copy.url });
      second = new Client({ connectionString: copy.url });
      observer = new Client({ connectionString: copy.url });
      await Promise.all([first, second, observer].map((db) => db.connect()));
      await first.query("begin");
      await seedClearance(first, id);
      const calls = photoCalls(first, id);
      asset = await calls.attached(calls.people.admin, id.pK);
      await first.query("commit");
      waiter = await backendPid(second);
      holder = await backendPid(observer);
    }, 120_000);

    afterAll(async () => {
      await Promise.all([first, second, observer].map((db) => db.end()));
      await drop();
    });

    const readsSince = async () =>
      (
        await observer.query(
          "select 1 from private.sensitive_read_audit where origin = 'media_real_photo'",
        )
      ).rowCount;

    const stopBeforeThePhotoIsHeld =
      "lock table public.media_assets in access exclusive mode";

    it("refuses an opening whose emergency grant runs out between the access check and the read, and records nothing", async () => {
      const one = photoCalls(first, id);
      const two = photoCalls(second, id);
      await first.query("begin");

      const grant = grantId(
        await one.must(one.people.finance, one.emergency(id.pK)),
      );

      await first.query("commit");

      const attempt = async (seconds: number) => {
        await observer.query("begin");

        try {
          await observer.query(stopBeforeThePhotoIsHeld);
          await second.query("begin");
          await first.query(
            `update authz.identity_access_grants as g
                set requested_at = g.requested_at - delta.shift,
                    decided_at = g.decided_at - delta.shift,
                    granted_at = g.granted_at - delta.shift,
                    expires_at = g.expires_at - delta.shift
               from (
                 select expires_at - (pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => $2)) as shift
                   from authz.identity_access_grants where id = $1
               ) as delta
              where g.id = $1`,
            [grant, seconds],
          );

          const opening = two.admit(two.people.finance, asset);
          let outcome: "waiting" | "settled" = "settled";

          try {
            outcome = await waitsOrSettles(observer, opening, waiter, holder);

            if (outcome === "waiting") {
              await observer.query(
                `select pg_catalog.pg_sleep_until(expires_at + interval '50 milliseconds')
                   from authz.identity_access_grants where id = $1`,
                [grant],
              );
            }
          } finally {
            await observer.query("commit");
          }

          const admitted = await opening;
          await second.query("commit");

          return { outcome, admitted };
        } catch (error) {
          await observer.query("rollback").catch(() => undefined);
          await second.query("rollback").catch(() => undefined);
          throw error;
        }
      };

      let result: Awaited<ReturnType<typeof attempt>> | null = null;

      for (const seconds of [3, 6, 12]) {
        const tried = await attempt(seconds);

        if (tried.outcome === "waiting") {
          result = tried;
          break;
        }
      }

      expect(result).toEqual({ outcome: "waiting", admitted: false });
      await expect(readsSince()).resolves.toBe(0);
    });

    it("holds the grant from the access check on, so that ending it waits for the opening", async () => {
      const one = photoCalls(first, id);
      const two = photoCalls(second, id);
      const reader = await backendPid(first);
      await first.query("begin");

      const grant = grantId(
        await one.must(one.people.finance, one.emergency(id.pK)),
      );

      await first.query("commit");
      await first.query("begin");
      await observer.query("begin");
      await observer.query(stopBeforeThePhotoIsHeld);
      const opening = one.admit(one.people.finance, asset);

      const whileReading = async () => {
        try {
          await waitsOn(observer, reader, holder);
          await second.query("begin");
          await second.query("set local lock_timeout = '250ms'");
          const ended = await two.ask(two.people.admin, two.end(grant));
          await second.query("rollback");

          return ended;
        } finally {
          await observer.query("commit");
        }
      };

      const early = await whileReading();
      await expect(opening).resolves.toBe(true);
      await first.query("commit");
      expect(early.code).toBe("55P03");
      await expect(readsSince()).resolves.toBe(1);
    });

    it("keeps a photo that is being set from the purge, and never sets one the purge retired", async () => {
      const one = photoCalls(first, id);
      const two = photoCalls(second, id);

      const old = async () => {
        await first.query("begin");
        const upload = await one.uploaded(one.people.admin, id.pV);
        await first.query(
          "update public.media_assets set updated_at = now() - interval '25 hours' where id = $1",
          [upload],
        );
        await first.query("commit");

        return upload;
      };

      const purge = async (db: Client) => {
        await db.query(
          "select public.fail_abandoned_media_uploads((public.open_media_purge_run(300)->>'fencing_token')::uuid)",
        );
      };

      const statusOf = async (upload: string) =>
        readRows(
          (
            await observer.query(
              "select status from public.media_assets where id = $1",
              [upload],
            )
          ).rows,
        );

      const kept = await old();
      await first.query("begin");
      await one.must(one.people.admin, one.setCall(id.pV, kept));
      await purge(second);
      await first.query("commit");
      await purge(second);
      await expect(statusOf(kept)).resolves.toEqual([{ status: "ready" }]);

      const retired = await old();
      await first.query("begin");
      await purge(first);
      await second.query("begin");
      const setting = two.ask(two.people.admin, two.setCall(id.pV, retired));
      await waitsOn(observer, waiter, await backendPid(first));
      await first.query("commit");
      const late = await setting;
      await second.query("commit");
      expect(late.code).toBe("P0002");
      await expect(statusOf(retired)).resolves.toEqual([{ status: "deleted" }]);
    });
  },
  60_000,
);

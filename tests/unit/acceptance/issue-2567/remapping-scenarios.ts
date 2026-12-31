import { expect, test } from "vitest";

import {
  checkRows,
  MATCHES,
  readWith,
  saved,
  stage,
  target,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import type { World } from "../issue-2557/harness";

export const remappingScenarios = (openWorld: () => Promise<World>) =>
  test.each(["fix", "exclude"])(
    "%s stays with Ana on recheck and never reaches Bea at the same position",
    async (action) => {
      const world = await openWorld();
      await turnOn(world);
      const s = stage(world, ["imports.prepare"]);

      const record = await toReview(
        s,
        [
          "First name,Last name,Email,Other;First name;Last name;Email",
          "Ana,,a@example.org,x;Bea;Reyes;b@example.org",
          "Gil,Lee,g@example.org,y;Tom;Will;t@example.org",
        ].join("\n"),
        1,
      );

      const changed = saved(
        await s.commands.editRows(s.caller(), {
          ...target(record),
          planRevision: 1,
          action,
          row: 2,
          ...(action === "fix" && { column: 2, seen: "", value: "Chen" }),
        }),
      );

      const checked = await checkRows(s, target(changed));
      expect(checked.plan?.groups).toMatchObject(
        action === "fix"
          ? { new: 2, needs_fixing: 0 }
          : { new: 1, left_out: 1 },
      );
      const header = { ...target(checked), headerRow: 1, separator: ";" };

      await expect(
        s.commands.confirmColumns(s.caller(), {
          ...target(checked),
          columns: MATCHES,
        }),
      ).resolves.toMatchObject({ outcome: "existing" });
      await expect(
        s.commands.confirmColumns(s.caller(), {
          ...target(checked),
          columns: [
            ...MATCHES.slice(0, 2),
            { column: 3, field: null, reason: "not_needed" },
            ...MATCHES.slice(3),
          ],
        }),
      ).resolves.toMatchObject({ code: "request_refused" });
      await expect(
        s.commands.confirmHeader(s.caller(), header),
      ).resolves.toMatchObject({ code: "request_refused" });
      await expect(
        s.queries.readImport(s.caller(), record.id),
      ).resolves.toMatchObject({ prepared: { mapping: { hasEdits: true } } });

      const reread = saved(await readWith(s, checked, ";"));

      const remapped = saved(
        await s.commands.confirmHeader(s.caller(), {
          ...header,
          ...target(reread),
          resetEdits: true,
        }),
      );

      const mapped = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(remapped),
          columns: [
            { column: 1, field: null, reason: "not_needed" },
            { column: 2, field: "first_name" },
            { column: 3, field: "last_name" },
            { column: 4, field: "email" },
          ],
        }),
      );

      s.matched.length = 0;
      const next = await checkRows(s, target(mapped));
      expect(next.plan?.groups).toMatchObject({ new: 2, left_out: 0 });
      expect(s.matched[0]).toMatchObject({
        row: 2,
        values: [
          { value: "Bea" },
          { value: "Reyes" },
          { value: "b@example.org" },
        ],
      });
    },
  );

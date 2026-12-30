import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { beforeEach, describe, expect, it } from "vitest";

import { DATA_TOOLS_KEYS } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import type { DataToolsLevel } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import { createImportsList } from "../../../../packages/api/src/admin/imports-migration/import-list";
import { wantedIn } from "../../../../packages/api/src/admin/imports-migration/import-list-answer";
import { IMPORT_NAME } from "../issue-2545/harness";
import { change as changeSwitch } from "../issue-2552/harness";
import {
  pressConfirm,
  saved,
  stage,
  start,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { EVERY_UNSEEN_SIGN, SEEN_BESIDE_THEM } from "./unseen-signs";

const refused = (code: string) => ({ outcome: "refused", code });

export const asked = (
  importId: string,
  name: string,
  expectedVersion = 0,
): JsonObject => ({
  operationId: randomUUID(),
  importId,
  expectedVersion,
  name,
});

export async function viewOf({ queries, caller }: Stage, importId: string) {
  const view = await queries.readImport(caller(), importId);

  if (view.outcome === "refused") {
    throw new Error(view.code);
  }

  return view;
}

export function describeRename(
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

    const setting = () => {
      const s = stage(world, []);

      const give = (held: DataToolsLevel, tenantId = world.A) =>
        s.permissions.grantLevel(world.personOf(tenantId), held, { tenantId });

      const grant = give("manage");

      const rename = async (request: JsonObject) =>
        await s.commands.rename(s.caller(), request);

      const listed = async () => {
        const list = await createImportsList(s.ports).read(
          s.caller(),
          wantedIn(new URLSearchParams()),
        );

        if ("outcome" in list) {
          throw new Error(list.code);
        }

        return list.imports;
      };

      return { ...s, s, give, grant, rename, listed };
    };

    it("shows the new name with who gave it and when, apart from who started it", async () => {
      const { s, rename, listed } = setting();
      const { id, name: before } = await start(s);

      const untouched = await viewOf(s, id);
      expect(untouched).toMatchObject({
        name: before,
        renamed: null,
        rename: { version: 0 },
      });
      await expect(listed()).resolves.toMatchObject([
        { id, name: before, renamed: null },
      ]);

      expect(saved(await rename(asked(id, IMPORT_NAME))).name).toBe(
        IMPORT_NAME,
      );

      const view = await viewOf(s, id);
      expect(view).toMatchObject({
        name: IMPORT_NAME,
        startedBy: untouched.startedBy,
        renamed: { by: untouched.startedBy },
        rename: { version: 1 },
      });
      expect(view.renamed?.when).toMatch(/^\d{1,2} \w+ \d{4}, \d{2}:\d{2} /u);
      await expect(listed()).resolves.toMatchObject([
        {
          id,
          name: IMPORT_NAME,
          startedBy: untouched.startedBy,
          renamed: view.renamed,
        },
      ]);
    });

    it.each([
      ["nothing", ""],
      ["spaces", "   "],
      ["line ends and tabs", "\n\t\r\n"],
      ["characters nobody sees", "\u00A0\u200B\u2060\u202E\uFEFF"],
      ["every sign that shows nothing", EVERY_UNSEEN_SIGN],
    ])("needs a name and keeps the old one for %s", async (_name, given) => {
      const { s, rename } = setting();
      const { id, name } = await start(s);
      const before = await world.recorded();

      await expect(rename(asked(id, given))).resolves.toEqual(
        refused("name_needed"),
      );
      await expect(world.recorded()).resolves.toEqual(before);
      await expect(viewOf(s, id)).resolves.toMatchObject({
        name,
        renamed: null,
      });
    });

    it.each([
      ["spaces around it", "  Spring letter  ", "Spring letter"],
      ["a line end inside it", "Spring\r\nletter\t2027", "Spring letter 2027"],
      ["a turned direction", "Spring \u202Eletter\u2066", "Spring letter"],
      ["joined signs", "Familie Müller 👩‍👩‍👧", "Familie Müller 👩‍👩‍👧"],
      ["200 signs", "🌱".repeat(200), "🌱".repeat(200)],
    ])("stores a tidy name when it has %s", async (_name, given, stored) => {
      const { s, rename } = setting();
      const { id } = await start(s);

      expect(saved(await rename(asked(id, given))).name).toBe(stored);
      await expect(viewOf(s, id)).resolves.toMatchObject({ name: stored });
    });

    it("takes every sign beside those as a name", async () => {
      const { s, rename } = setting();
      const { id } = await start(s);

      for (const [version, name] of SEEN_BESIDE_THEM.entries()) {
        expect(saved(await rename(asked(id, name, version))).name).toBe(name);
      }
    });

    it.each([
      ["more than 200 signs", { name: "🌱".repeat(201) }],
      ["no name at all", { name: null }],
      ["a version that can't be", { expectedVersion: -1 }],
      ["no operation", { operationId: null }],
      ["another field", { fileName: "people.csv" }],
    ])(
      "refuses a request with %s and changes nothing",
      async (_name, given) => {
        const { s, rename } = setting();
        const { id } = await start(s);
        const before = await world.recorded();

        await expect(
          rename({ ...asked(id, IMPORT_NAME), ...given }),
        ).resolves.toEqual(refused("request_refused"));
        await expect(world.recorded()).resolves.toEqual(before);
      },
    );

    it("answers a repeated request alike and records one change", async () => {
      const { s, rename } = setting();
      const { id } = await start(s);
      const request = asked(id, IMPORT_NAME);

      expect(await rename(request)).toMatchObject({ outcome: "recorded" });
      const once = await world.recorded();

      expect(await rename(request)).toMatchObject({
        outcome: "existing",
        import: { name: IMPORT_NAME },
      });
      await expect(world.recorded()).resolves.toEqual(once);
      await expect(world.activity(id)).resolves.toEqual([
        {
          sequence: 1,
          activity: "renamed",
          operation_id: request.operationId,
          actor_id: s.caller().assignment.userId,
          import_revision: null,
        },
      ]);
    });

    it.each([
      ["with its name", IMPORT_NAME],
      ["with the name of now", "Autumn letter"],
      ["with a third name", "Winter letter"],
    ])(
      "says that the name was changed when an earlier request arrives again %s",
      async (_name, given) => {
        const { s, rename } = setting();
        const { id } = await start(s);
        const first = asked(id, IMPORT_NAME);
        await rename(first);
        await rename(asked(id, "Autumn letter", 1));
        const before = await world.recorded();

        await expect(rename({ ...first, name: given })).resolves.toEqual(
          refused("changed_elsewhere"),
        );
        await expect(world.recorded()).resolves.toEqual(before);
        await expect(viewOf(s, id)).resolves.toMatchObject({
          name: "Autumn letter",
          rename: { version: 2 },
        });
      },
    );

    it("refuses one operation for another name or another import", async () => {
      const { s, rename } = setting();
      const { id } = await start(s);
      const other = await start(s);
      const request = asked(id, IMPORT_NAME);
      await rename(request);
      const before = await world.recorded();

      for (const changes of [
        { name: "Autumn letter" },
        { importId: other.id },
      ]) {
        await expect(rename({ ...request, ...changes })).resolves.toEqual(
          refused("request_refused"),
        );
      }

      await expect(world.recorded()).resolves.toEqual(before);
    });

    it("refuses a name given to an older version, and takes it for the latest", async () => {
      const { s, rename } = setting();
      const { id } = await start(s);
      await rename(asked(id, IMPORT_NAME));

      await expect(rename(asked(id, "Autumn letter"))).resolves.toEqual(
        refused("changed_elsewhere"),
      );
      await expect(viewOf(s, id)).resolves.toMatchObject({
        name: IMPORT_NAME,
        rename: { version: 1 },
      });

      saved(await rename(asked(id, "Autumn letter", 1)));
      await expect(viewOf(s, id)).resolves.toMatchObject({
        name: "Autumn letter",
        rename: { version: 2 },
      });
    });

    it("records nothing when the name stays the same", async () => {
      const { s, rename } = setting();
      const { id, name } = await start(s);
      const before = await world.recorded();

      expect(await rename(asked(id, `${name} `))).toMatchObject({
        outcome: "existing",
        import: { name },
      });
      await expect(world.recorded()).resolves.toEqual(before);
    });

    it("leaves the file, the revisions, the checked rows and the way to Confirm as they were", async () => {
      const { s, rename } = setting();
      const checked = await toReview(s);
      const before = await viewOf(s, checked.id);

      saved(await rename(asked(checked.id, IMPORT_NAME)));

      const after = await viewOf(s, checked.id);

      expect(after).toEqual({
        ...before,
        discard: after.discard,
        name: IMPORT_NAME,
        renamed: expect.anything() as unknown,
        rename: { version: 1 },
      });
      expect(await pressConfirm(s, checked.id)).toMatchObject({
        started: true,
      });
      saved(await rename(asked(checked.id, "Autumn letter", 1)));
      await expect(viewOf(s, checked.id)).resolves.toMatchObject({
        confirmed: true,
        name: "Autumn letter",
      });
    });

    it("offers no change of name to View, and refuses it, but shows what others gave", async () => {
      const { s, give, grant, rename, listed } = setting();
      const { id } = await start(s);
      saved(await rename(asked(id, IMPORT_NAME)));
      grant.revoke();
      give("view");
      const before = await world.recorded();

      const view = await viewOf(s, id);
      expect(view).toMatchObject({
        name: IMPORT_NAME,
        followOnly: true,
        renamed: { by: view.startedBy },
        rename: null,
      });
      await expect(listed()).resolves.toMatchObject([
        { name: IMPORT_NAME, renamed: view.renamed },
      ]);
      await expect(rename(asked(id, "Autumn letter", 1))).resolves.toEqual(
        refused("access_refused"),
      );
      await expect(world.recorded()).resolves.toEqual(before);
    });

    it("asks for the Manage level itself, now and in this ministry", async () => {
      const { s, give, grant, rename } = setting();
      const { id } = await start(s);
      grant.revoke();

      for (const key of DATA_TOOLS_KEYS) {
        s.permissions.grant(world.personOf(world.A), key, {
          tenantId: world.A,
        });
      }

      s.permissions.grantLevel(world.personOf(world.A), "manage", {
        tenantId: world.B,
      });
      s.permissions.grantLevel(world.personOf(world.A), "manage", {
        tenantId: world.A,
        endsAt: s.ports.access?.now() ?? new Date(0),
      });

      await expect(rename(asked(id, IMPORT_NAME))).resolves.toEqual(
        refused("access_refused"),
      );
      await expect(viewOf(s, id)).resolves.toMatchObject({ rename: null });

      give("admin");
      saved(await rename(asked(id, IMPORT_NAME)));
      s.permissions.setState("unavailable");
      await expect(rename(asked(id, "Autumn letter", 1))).resolves.toEqual(
        refused("temporarily_unavailable"),
      );
    });

    it("finds no import of another ministry, and none that isn't there", async () => {
      const { s, give, rename } = setting();
      give("manage", world.B);
      const foreign = await start({ ...s, caller: () => s.caller(world.B) });
      const before = await world.recorded();

      for (const id of [foreign.id, randomUUID()]) {
        await expect(rename(asked(id, IMPORT_NAME))).resolves.toEqual(
          refused("import_not_found"),
        );
      }

      await expect(world.recorded()).resolves.toEqual(before);
    });

    it("changes no name while this kind of import is switched off", async () => {
      const { s, rename } = setting();
      const { id, name } = await start(s);
      await changeSwitch(world, world.A, "people_import", false);

      await expect(rename(asked(id, IMPORT_NAME))).resolves.toEqual(
        refused("not_switched_on"),
      );
      await expect(viewOf(s, id)).resolves.toMatchObject({ name });
    });
  });
}

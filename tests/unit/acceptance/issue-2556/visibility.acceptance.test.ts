import { beforeEach, describe, expect, it, vi } from "vitest";

import { projectValues } from "../../../../packages/api/src/admin/imports-migration/data-tools-area";
import { DATA_TOOLS_KEYS } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import { SELF_IMPORT } from "../issue-2552/harness";
import {
  COLLEAGUE,
  FOREIGN_IMPORT,
  IMPORT,
  NOW,
  PERSON,
  shellWorld,
  UNKNOWN_IMPORT,
} from "./shell-world";

const KINDS = ["people_import", "gift_file", "switch"];

let world: ReturnType<typeof shellWorld>;

beforeEach(() => {
  world = shellWorld();
});

describe("#2556 one visibility decision", () => {
  it.each(DATA_TOOLS_KEYS.flatMap((key) => KINDS.map((kind) => [key, kind])))(
    "shows the entry to a holder of %s while %s is on",
    async (key, kind) => {
      const held = DATA_TOOLS_KEYS.find((candidate) => candidate === key);

      if (held === undefined) {
        throw new TypeError(key);
      }

      world.permissions.grant(PERSON, held, { tenantId: world.A });

      await expect(world.showsEntry()).resolves.toBe(false);
      await world.turnOn(kind);
      await expect(world.showsEntry()).resolves.toBe(true);
      await expect(world.showsEntry(COLLEAGUE)).resolves.toBe(false);
      await world.turnOff(kind);
      await expect(world.showsEntry()).resolves.toBe(false);
    },
  );

  it("never counts a kind registered outside Data Tools", async () => {
    world.permissions.grantLevel(PERSON, "admin", { tenantId: world.A });
    await world.turnOn(SELF_IMPORT);

    await expect(world.showsEntry()).resolves.toBe(false);
  });

  it("needs the key in this ministry, now, and not revoked", async () => {
    await world.turnOn("people_import");

    const other = world.permissions.grantLevel(PERSON, "view", {
      tenantId: world.B,
    });

    await expect(world.showsEntry()).resolves.toBe(false);
    other.revoke();

    world.permissions.grantLevel(PERSON, "view", {
      tenantId: world.A,
      endsAt: new Date(NOW.getTime() + 1000),
    });
    await expect(world.showsEntry()).resolves.toBe(true);
    world.permissions.moveClockTo(new Date(NOW.getTime() + 1000));
    await expect(world.showsEntry()).resolves.toBe(false);
  });

  it("does not count an owner's own permission as a Data Tools key", async () => {
    await world.turnOn("people_import");
    world.permissions.grant(PERSON, "record_contributions", {
      tenantId: world.A,
    });
    world.permissions.grant(PERSON, "clearance", { tenantId: world.A });

    await expect(world.decide()).resolves.toEqual({ state: "no_access" });
  });

  it.each(["absent", "unavailable"] as const)(
    "hides the entry while the module is %s",
    async (state) => {
      world.permissions.grantLevel(PERSON, "admin", { tenantId: world.A });
      await world.turnOn("people_import");
      world.permissions.setState(state);

      await expect(world.showsEntry()).resolves.toBe(false);
    },
  );

  it("reads the permission service once for one decision", async () => {
    await world.decide();

    expect(world.accessReads()).toBe(1);
  });
});

describe("#2556 the area at its addresses", () => {
  it("opens for a holder with every kind off", async () => {
    world.permissions.grantLevel(PERSON, "view", { tenantId: world.A });

    await expect(world.decide()).resolves.toEqual({
      state: "open",
      held: ["imports.view"],
    });
  });

  it("answers no access without a key, and to everyone while the service is unavailable", async () => {
    world.permissions.grantLevel(PERSON, "admin", { tenantId: world.A });

    await expect(world.decide(COLLEAGUE)).resolves.toEqual({
      state: "no_access",
    });
    world.permissions.setState("unavailable");
    await expect(world.decide()).resolves.toEqual({ state: "no_access" });
  });

  it("answers absent to everyone, an Owner included, while the module is absent", async () => {
    world.permissions.grantLevel(PERSON, "admin", { tenantId: world.A });
    world.permissions.setState("absent");

    await expect(world.decide()).resolves.toEqual({ state: "absent" });
    await expect(world.decide(COLLEAGUE)).resolves.toEqual({
      state: "absent",
    });
  });
});

describe("#2556 imports at their addresses", () => {
  it("finds only an import of the person's own ministry", async () => {
    const answers = await Promise.all(
      [IMPORT, FOREIGN_IMPORT, UNKNOWN_IMPORT, "not-an-id"].map(
        async (id) => await world.area.findImport(world.subject(), id),
      ),
    );

    expect(answers).toEqual([
      { id: IMPORT, name: "Spring supporters" },
      undefined,
      undefined,
      undefined,
    ]);
  });
});

describe("#2556 Request access", () => {
  it("requires View to request Manage, even for another Data Tools holder", async () => {
    world.permissions.grant(PERSON, "imports.reverse", { tenantId: world.A });
    await expect(world.area.requestManageAccess(world.subject())).resolves.toBe(
      "absent",
    );
    expect(world.requests).toEqual([]);
  });

  it("reports an unavailable Manage request without creating one", async () => {
    world.permissions.setState("unavailable");
    await expect(world.area.requestManageAccess(world.subject())).resolves.toBe(
      "unavailable",
    );
    expect(world.requests).toEqual([]);
  });

  it("requests Manage for a follower only while Prepare is missing", async () => {
    world.permissions.grantLevel(PERSON, "view", { tenantId: world.A });
    await expect(world.area.requestManageAccess(world.subject())).resolves.toBe(
      "requested",
    );
    world.permissions.grant(PERSON, "imports.prepare", { tenantId: world.A });
    await expect(world.area.requestManageAccess(world.subject())).resolves.toBe(
      "has_access",
    );
    expect(world.requests).toEqual([
      {
        tenantId: world.A,
        personId: PERSON,
        title: "Request Data Tools Manage access",
      },
    ]);
  });

  it("creates one named request for the person in their ministry", async () => {
    await expect(world.area.requestAccess(world.subject())).resolves.toBe(
      "requested",
    );
    expect(world.requests).toEqual([
      {
        tenantId: world.A,
        personId: PERSON,
        title: "Request access to Data Tools",
      },
    ]);
  });

  it("still works while the permission service is unavailable", async () => {
    world.permissions.setState("unavailable");

    await expect(world.area.requestAccess(world.subject())).resolves.toBe(
      "requested",
    );
  });

  it("writes nothing while the module is absent", async () => {
    world.permissions.setState("absent");

    await expect(world.area.requestAccess(world.subject())).resolves.toBe(
      "absent",
    );
    expect(world.requests).toEqual([]);
  });

  it("writes nothing for a person who already has access", async () => {
    world.permissions.grantLevel(PERSON, "view", { tenantId: world.A });

    await expect(world.area.requestAccess(world.subject())).resolves.toBe(
      "has_access",
    );
    expect(world.requests).toEqual([]);
  });
});

describe("#2556 Hide values", () => {
  const read = vi.fn<() => Promise<string>>();

  beforeEach(() => {
    read.mockReset().mockResolvedValue("ada@example.test");
  });

  it("returns values to a holder of the key they need", async () => {
    await expect(
      projectValues(
        { held: ["imports.view", "imports.prepare"], hidden: false },
        "imports.prepare",
        read,
      ),
    ).resolves.toEqual({ shown: true, values: "ada@example.test" });
  });

  it("never reads the values while they are hidden", async () => {
    await expect(
      projectValues(
        { held: ["imports.prepare"], hidden: true },
        "imports.prepare",
        read,
      ),
    ).resolves.toEqual({ shown: false, because: "hidden" });
    expect(read).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "gives a person without the key nothing, with Hide values %s",
    async (hidden) => {
      await expect(
        projectValues(
          { held: ["imports.view"], hidden },
          "imports.prepare",
          read,
        ),
      ).resolves.toEqual({ shown: false, because: "not_permitted" });
      expect(read).not.toHaveBeenCalled();
    },
  );
});

import { beforeEach, describe, expect, it, vi } from "vitest";

import { createDataToolsArea } from "../../../../packages/api/src/admin/imports-migration/data-tools-area";
import { DATA_TOOLS_KEYS } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import type { DataToolsLevel } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import { PERSON, shellWorld } from "../issue-2556/shell-world";

type ClearanceCheck = (tenantId: string) => Promise<boolean>;

describe("#2579 the notice that nobody who may review has clearance", () => {
  let world: ReturnType<typeof shellWorld>;
  let cleared: Set<string>;

  const hasClearedManageHolder = vi.fn<ClearanceCheck>();

  beforeEach(() => {
    world = shellWorld();
    cleared = new Set();
    hasClearedManageHolder
      .mockReset()
      .mockImplementation(
        async (tenantId) => await Promise.resolve(cleared.has(tenantId)),
      );
  });

  const giveLevel = (level: DataToolsLevel, tenantId = world.A) =>
    world.permissions.grantLevel(PERSON, level, { tenantId });

  const isNeeded = async (check?: ClearanceCheck) => {
    const area = createDataToolsArea({
      ...world.ports,
      hasClearedManageHolder: check,
    });

    const subject = world.subject();

    return await area.needsClearanceNotice(subject, await area.decide(subject));
  };

  it("is for an Admin while nobody of their own ministry has clearance", async () => {
    giveLevel("admin");

    await expect(isNeeded(hasClearedManageHolder)).resolves.toBe(true);
    cleared.add(world.B);
    await expect(isNeeded(hasClearedManageHolder)).resolves.toBe(true);
    cleared.add(world.A);
    await expect(isNeeded(hasClearedManageHolder)).resolves.toBe(false);
  });

  it.each(["view", "manage"] as const)(
    "is never for a holder of %s, and asks nothing for them",
    async (level) => {
      giveLevel(level);

      await expect(isNeeded(hasClearedManageHolder)).resolves.toBe(false);
      expect(hasClearedManageHolder).not.toHaveBeenCalled();
    },
  );

  it.each(DATA_TOOLS_KEYS)(
    "is not for a holder of %s alone",
    async (permission) => {
      world.permissions.grant(PERSON, permission, { tenantId: world.A });

      await expect(isNeeded(hasClearedManageHolder)).resolves.toBe(false);
      expect(hasClearedManageHolder).not.toHaveBeenCalled();
    },
  );

  it("is not for the Admin of another ministry", async () => {
    giveLevel("admin", world.B);

    await expect(isNeeded(hasClearedManageHolder)).resolves.toBe(false);
    expect(hasClearedManageHolder).not.toHaveBeenCalled();
  });

  it("stays away while nothing can say who has clearance", async () => {
    giveLevel("admin");

    await expect(isNeeded()).resolves.toBe(false);
  });

  it("stays away when the question gets no answer", async () => {
    giveLevel("admin");
    hasClearedManageHolder.mockRejectedValue(
      new Error("The permission service is unavailable."),
    );

    await expect(isNeeded(hasClearedManageHolder)).resolves.toBe(false);
    expect(hasClearedManageHolder).toHaveBeenCalledExactlyOnceWith(world.A);
  });
});

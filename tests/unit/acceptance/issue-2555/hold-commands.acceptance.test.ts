import { randomUUID } from "node:crypto";

import type { Json } from "@asym/database/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { accessSubject } from "../../../../packages/api/src/admin/imports-migration/data-tools-access";
import type { DataToolsLevel } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import { createLegalHoldCommands } from "../../../../packages/api/src/admin/imports-migration/legal-hold-commands";
import {
  HOLD_REASONS,
  RELEASE_REASONS,
} from "../../../../packages/api/src/admin/imports-migration/legal-hold-records";
import type {
  HoldAuthority,
  HoldPlacing,
  HoldRelease,
  LegalHoldRecords,
} from "../../../../packages/api/src/admin/imports-migration/legal-hold-records";
import { refuse } from "../../../../packages/api/src/admin/imports-migration/source-binding-ports";
import { dataToolsModule } from "../issue-2548/data-tools-module";

const A = randomUUID();
const B = randomUUID();
const NOW = new Date("2027-04-01T09:00:00.000Z");

const PLACING = {
  operationId: randomUUID(),
  scope: "ministry",
  reason: "litigation",
  reviewOn: "2027-09-01",
};

const RELEASE = {
  operationId: randomUUID(),
  holdId: randomUUID(),
  reason: "matter_ended",
};

const refused = (code: string) => ({ outcome: "refused", code });

describe("#2555 who may place, release and list a Legal hold", () => {
  let phase12: ReturnType<typeof dataToolsModule>;

  const hold = {
    id: PLACING.operationId,
    scope: "ministry",
    importId: null,
    reason: "litigation",
    reviewOn: PLACING.reviewOn,
    placedAs: "member",
    placedBy: null,
    placedAt: NOW.toISOString(),
    released: null,
    classes: {},
    alreadyDeleted: 0,
    partlyDeleted: 0,
    files: 0,
    filesPending: 0,
  } as const;

  const changed = { outcome: "recorded", requestId: undefined, hold } as const;

  const records = {
    place: vi.fn<LegalHoldRecords["place"]>(),
    release: vi.fn<LegalHoldRecords["release"]>(),
    list: vi.fn<LegalHoldRecords["list"]>(),
  };

  const openRecords =
    vi.fn<
      (authority: HoldAuthority) => Promise<LegalHoldRecords | undefined>
    >();

  beforeEach(() => {
    phase12 = dataToolsModule({ ownerGroups: {}, now: NOW });
    records.place.mockReset().mockResolvedValue(changed);
    records.release.mockReset().mockResolvedValue(changed);
    records.list
      .mockReset()
      .mockResolvedValue({ outcome: "found", holds: [hold] });
    openRecords.mockReset().mockResolvedValue(records);
  });

  const askAll = async (
    personId: string,
    { tenantId = A, access = phase12.ports } = {},
  ) => {
    const commands = createLegalHoldCommands({ access, openRecords });
    const subject = accessSubject({ tenantId, profileId: personId });

    return await Promise.all([
      commands.place(subject, PLACING),
      commands.release(subject, RELEASE),
      commands.list(subject),
    ]);
  };

  const all = (answer: Json) => [answer, answer, answer];

  const reached = () =>
    [records.place, records.release, records.list].map(
      (call) => call.mock.calls.length,
    );

  it("lets a member who holds Run the Switch, and records each use", async () => {
    const person = randomUUID();
    phase12.grant(person, "imports.switch", { tenantId: A });

    await expect(askAll(person)).resolves.toMatchObject([
      { outcome: "recorded" },
      { outcome: "recorded" },
      { outcome: "found" },
    ]);
    expect(openRecords.mock.calls).toEqual([
      ["member"],
      ["member"],
      ["member"],
    ]);
    expect(phase12.uses).toEqual(
      Array.from({ length: 3 }, () => ({
        tenantId: A,
        personId: person,
        key: "imports.switch",
        usedAt: NOW,
      })),
    );
  });

  it("lets Asym's legal role through its own right, and as itself", async () => {
    const person = randomUUID();
    phase12.markAsym(person);
    phase12.grant(person, "asym_legal_hold", { tenantId: A });
    await askAll(person);

    expect(openRecords.mock.calls).toEqual([
      ["asym_legal"],
      ["asym_legal"],
      ["asym_legal"],
    ]);
    expect(reached()).toEqual([1, 1, 1]);
  });

  it("has no way in for Asym's legal role until its records exist", async () => {
    const person = randomUUID();
    phase12.markAsym(person);
    phase12.grant(person, "asym_legal_hold", { tenantId: A });
    openRecords.mockResolvedValue(undefined);

    await expect(askAll(person)).resolves.toEqual(
      all(refused("temporarily_unavailable")),
    );
  });

  it.each<DataToolsLevel>(["view", "manage"])(
    "refuses a member with the level %s",
    async (level) => {
      const person = randomUUID();
      phase12.grantLevel(person, level, { tenantId: A });

      await expect(askAll(person)).resolves.toEqual(
        all(refused("access_refused")),
      );
      expect(openRecords).not.toHaveBeenCalled();
    },
  );

  it("refuses every other right, a right in another ministry, and one that has ended", async () => {
    const importer = randomUUID();
    phase12.grant(importer, "imports.run", { tenantId: A });
    phase12.grant(importer, "imports.prepare", { tenantId: A });
    const elsewhere = randomUUID();
    phase12.grant(elsewhere, "imports.switch", { tenantId: B });
    const former = randomUUID();
    phase12.grant(former, "imports.switch", { tenantId: A }).revoke();
    const ended = randomUUID();
    phase12.grant(ended, "imports.switch", { tenantId: A, endsAt: NOW });

    for (const person of [importer, elsewhere, former, ended]) {
      await expect(askAll(person)).resolves.toEqual(
        all(refused("access_refused")),
      );
    }

    expect(openRecords).not.toHaveBeenCalled();
  });

  it("refuses an Asym person without the legal right, and a member who was given it", async () => {
    const asym = randomUUID();
    phase12.markAsym(asym);
    phase12.grant(asym, "imports.switch", { tenantId: A });
    const member = randomUUID();
    phase12.grant(member, "asym_legal_hold", { tenantId: A });

    for (const person of [asym, member]) {
      await expect(askAll(person)).resolves.toEqual(
        all(refused("access_refused")),
      );
    }

    expect(openRecords).not.toHaveBeenCalled();
  });

  it("refuses while the module is absent or away, and when the use can't be recorded", async () => {
    const person = randomUUID();
    phase12.grant(person, "imports.switch", { tenantId: A });
    const unavailable = all(refused("temporarily_unavailable"));

    phase12.setState("absent");
    await expect(askAll(person)).resolves.toEqual(unavailable);
    phase12.setState("unavailable");
    await expect(askAll(person)).resolves.toEqual(unavailable);
    phase12.setState("present");
    phase12.breakAudit();
    await expect(askAll(person)).resolves.toEqual(unavailable);
    expect(openRecords).not.toHaveBeenCalled();
  });

  it("decides who may before it reads what was asked", async () => {
    const person = randomUUID();
    phase12.grant(person, "imports.switch", { tenantId: A });

    const commands = createLegalHoldCommands({
      access: phase12.ports,
      openRecords,
    });

    for (const [profileId, code] of [
      [randomUUID(), "access_refused"],
      [person, "request_refused"],
    ] as const) {
      const subject = accessSubject({ tenantId: A, profileId });

      await expect(commands.place(subject, {})).resolves.toEqual(refused(code));
      await expect(commands.release(subject, {})).resolves.toEqual(
        refused(code),
      );
    }

    expect(openRecords).not.toHaveBeenCalled();
  });

  it("refuses everybody while no module is connected", async () => {
    const commands = createLegalHoldCommands({ openRecords });

    await expect(
      commands.list(accessSubject({ tenantId: A, profileId: randomUUID() })),
    ).resolves.toEqual(refused("temporarily_unavailable"));
  });
});

describe("#2555 what a Legal hold must say", () => {
  const person = randomUUID();
  const subject = accessSubject({ tenantId: A, profileId: person });
  const asked: (HoldPlacing | HoldRelease)[] = [];

  const answer = async (request: HoldPlacing | HoldRelease) => {
    asked.push(request);

    return await Promise.resolve(refuse("changed_elsewhere"));
  };

  const commands = () => {
    const phase12 = dataToolsModule({ ownerGroups: {}, now: NOW });
    phase12.grant(person, "imports.switch", { tenantId: A });

    return createLegalHoldCommands({
      access: phase12.ports,
      openRecords: async () =>
        await Promise.resolve({
          place: answer,
          release: answer,
          list: vi.fn(),
        }),
    });
  };

  beforeEach(() => {
    asked.length = 0;
  });

  it("takes each reason, for a ministry and for one import", async () => {
    const onImport = { ...PLACING, scope: "import", importId: randomUUID() };

    for (const reason of HOLD_REASONS) {
      await commands().place(subject, { ...PLACING, reason });
      await commands().place(subject, { ...onImport, reason });
    }

    for (const reason of RELEASE_REASONS) {
      await commands().release(subject, { ...RELEASE, reason });
    }

    expect(asked).toHaveLength(
      2 * HOLD_REASONS.length + RELEASE_REASONS.length,
    );
    expect(asked[1]).toEqual({ ...onImport, reason: HOLD_REASONS[0] });
  });

  it.each<[string, Json]>([
    ["nothing", {}],
    ["no scope", { ...PLACING, scope: null }],
    ["a scope that is not known", { ...PLACING, scope: "person" }],
    ["one import without saying which", { ...PLACING, scope: "import" }],
    ["an import for a whole ministry", { ...PLACING, importId: randomUUID() }],
    ["no reason", { ...PLACING, reason: null }],
    ["a reason in free text", { ...PLACING, reason: "Reyes v. Okoro" }],
    ["no review date", { ...PLACING, reviewOn: null }],
    ["a review date that is no day", { ...PLACING, reviewOn: "2027-02-30" }],
    ["a review date without end", { ...PLACING, reviewOn: "infinity" }],
    ["a note", { ...PLACING, note: "Reyes" }],
    ["no operation", { ...PLACING, operationId: "" }],
  ])("refuses a hold with %s", async (_name, given) => {
    await expect(commands().place(subject, given)).resolves.toEqual(
      refused("request_refused"),
    );
    expect(asked).toEqual([]);
  });

  it.each<[string, Json]>([
    ["no reason", { ...RELEASE, reason: null }],
    ["a reason to place one", { ...RELEASE, reason: "litigation" }],
    ["no hold", { ...RELEASE, holdId: null }],
    ["a review date", { ...RELEASE, reviewOn: "2027-09-01" }],
  ])("refuses a release with %s", async (_name, given) => {
    await expect(commands().release(subject, given)).resolves.toEqual(
      refused("request_refused"),
    );
    expect(asked).toEqual([]);
  });
});

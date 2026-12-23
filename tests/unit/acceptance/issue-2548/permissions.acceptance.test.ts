import { beforeEach, describe, expect, it } from "vitest";

import {
  SWITCH_DECISIONS,
  accessSubject,
  createDataToolsAccess,
  switchDecision,
} from "../../../../packages/api/src/admin/imports-migration/data-tools-access";
import type {
  AccessNeed,
  OwnerPermission,
  SwitchDecision,
} from "../../../../packages/api/src/admin/imports-migration/data-tools-access";
import {
  DATA_TOOLS_KEYS,
  SENSITIVE_KEYS,
  keysOfLevel,
} from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import type { DataToolsKey } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import { dataToolsModule } from "./data-tools-module";

const A = "a0000000-0000-4000-8000-000000000001";
const B = "b0000000-0000-4000-8000-000000000001";
const OWNER = "10000000-0000-4000-8000-000000000001";
const PERSON = "10000000-0000-4000-8000-000000000002";
const NOW = new Date("2027-04-01T09:00:00.000Z");
const SOONEST = new Date("2027-04-01T10:00:00.000Z");
const SOON = new Date("2027-04-02T09:00:00.000Z");
const LATER = new Date("2027-05-01T09:00:00.000Z");

const ALLOWED = { allowed: true, endsAt: null };
const NOT_HELD = { allowed: false, reason: "not_held" };
const UNAVAILABLE = { allowed: false, reason: "service_unavailable" };
const ABSENT = { allowed: false, reason: "module_absent" };

const EXTRAS: Readonly<Partial<Record<SwitchDecision, OwnerPermission>>> = {
  narrowing: "clearance",
  money_commit: "record_contributions",
  history_correction: "correct_giving_history",
  field_creation: "create_fields",
};

const DECISIONS = [
  "start_switch",
  "census_answer",
  "disposition",
  "attestation",
  "plan_decision",
  "match_decision",
  "reconciliation_control",
  "reconciliation_sign_off",
  "commit",
  "tail_closure",
  "decommission",
  "reassign_lead",
  "practice_copy",
  "legal_hold",
  "narrowing",
  "money_commit",
  "history_correction",
  "field_creation",
] as const satisfies readonly SwitchDecision[];

let phase12: ReturnType<typeof dataToolsModule>;
let access: ReturnType<typeof createDataToolsAccess>;

const subject = (personId: string, tenantId = A) =>
  accessSubject({ tenantId, profileId: personId });

const ask = async (personId: string, need: AccessNeed, tenantId = A) =>
  await access.decide(subject(personId, tenantId), need);

const allowedKeys = async (personId: string, tenantId = A) => {
  const answers = await Promise.all(
    DATA_TOOLS_KEYS.map(async (key) => {
      const { allowed } = await ask(personId, { key }, tenantId);

      return allowed ? [key] : [];
    }),
  );

  return answers.flat();
};

beforeEach(() => {
  phase12 = dataToolsModule({ ownerGroups: { owners: A }, now: NOW });
  phase12.join("owners", OWNER);
  access = createDataToolsAccess(phase12.ports);
});

describe("#2548 single permissions", () => {
  it.each(DATA_TOOLS_KEYS)("%s is granted on its own", async (key) => {
    phase12.grant(PERSON, key, { tenantId: A });

    await expect(allowedKeys(PERSON)).resolves.toEqual([key]);
    await expect(ask(PERSON, { key })).resolves.toEqual(ALLOWED);
  });
});

describe("#2548 levels", () => {
  it.each([
    ["view", ["imports.view"]],
    ["manage", ["imports.view", "imports.prepare", "imports.run"]],
    ["admin", [...DATA_TOOLS_KEYS]],
  ] as const)(
    "%s holds its own keys and those below it",
    async (level, keys) => {
      phase12.grantLevel(PERSON, level, { tenantId: A });

      await expect(allowedKeys(PERSON)).resolves.toEqual(keys);
      expect(keysOfLevel(level)).toEqual(keys);
    },
  );

  it("lets a member of a group given Manage prepare and confirm, and refuses every Admin key", async () => {
    phase12.giveGroup("importers", { tenantId: A, level: "manage" });
    phase12.join("importers", PERSON);

    await expect(allowedKeys(PERSON)).resolves.toEqual([
      "imports.view",
      "imports.prepare",
      "imports.run",
    ]);

    for (const key of SENSITIVE_KEYS) {
      await expect(ask(PERSON, { key })).resolves.toEqual(NOT_HELD);
    }
  });

  it("starts with the Owner group at Admin and nothing for anyone else", async () => {
    await expect(allowedKeys(OWNER)).resolves.toEqual([...DATA_TOOLS_KEYS]);
    await expect(allowedKeys(PERSON)).resolves.toEqual([]);
  });

  it("refuses a removed grant at the very next decision", async () => {
    const grant = phase12.grant(PERSON, "imports.run", { tenantId: A });
    await expect(ask(PERSON, { key: "imports.run" })).resolves.toEqual(ALLOWED);

    grant.revoke();
    await expect(ask(PERSON, { key: "imports.run" })).resolves.toEqual(
      NOT_HELD,
    );

    phase12.leave("owners", OWNER);
    await expect(allowedKeys(OWNER)).resolves.toEqual([]);
  });
});

describe("#2548 where and how long", () => {
  it("never answers for one Tenant from a grant in another", async () => {
    phase12.grantLevel(PERSON, "admin", { tenantId: B });

    await expect(allowedKeys(PERSON, A)).resolves.toEqual([]);
    await expect(allowedKeys(PERSON, B)).resolves.toEqual([...DATA_TOOLS_KEYS]);
  });

  it("refuses a grant from the moment it ends", async () => {
    phase12.grant(PERSON, "imports.prepare", { tenantId: A, endsAt: SOON });

    await expect(ask(PERSON, { key: "imports.prepare" })).resolves.toEqual({
      allowed: true,
      endsAt: SOON,
    });

    phase12.moveClockTo(SOON);
    await expect(ask(PERSON, { key: "imports.prepare" })).resolves.toEqual(
      NOT_HELD,
    );
  });

  it.each([
    ["the second", LATER, SOON, SOON],
    ["the first", SOON, LATER, SOON],
    ["only the first", SOON, null, SOON],
    ["only the second", null, SOON, SOON],
    ["neither", null, null, null],
  ])(
    "returns the earliest end among the permissions it relied on when %s ends first",
    async (_name, switchEnds, clearanceEnds, endsAt) => {
      phase12.grant(PERSON, "imports.switch", {
        tenantId: A,
        endsAt: switchEnds,
      });
      phase12.grant(PERSON, "clearance", {
        tenantId: A,
        endsAt: clearanceEnds,
      });
      phase12.grant(PERSON, "imports.view", { tenantId: A, endsAt: SOONEST });

      await expect(ask(PERSON, switchDecision("narrowing"))).resolves.toEqual({
        allowed: true,
        endsAt,
      });
    },
  );

  it("relies on the grant that lasts longest when several give one permission", async () => {
    phase12.grant(PERSON, "imports.run", { tenantId: A, endsAt: SOON });
    phase12.grantLevel(PERSON, "manage", { tenantId: A, endsAt: LATER });

    await expect(ask(PERSON, { key: "imports.run" })).resolves.toEqual({
      allowed: true,
      endsAt: LATER,
    });

    phase12.grantLevel(PERSON, "manage", { tenantId: A });
    await expect(ask(PERSON, { key: "imports.run" })).resolves.toEqual(ALLOWED);
  });
});

describe("#2548 failing closed", () => {
  it("refuses everyone while the permission service is unavailable, and keeps no earlier allow", async () => {
    await expect(ask(OWNER, { key: "imports.view" })).resolves.toEqual(ALLOWED);

    phase12.setState("unavailable");

    for (const key of DATA_TOOLS_KEYS) {
      await expect(ask(OWNER, { key })).resolves.toEqual(UNAVAILABLE);
    }

    phase12.setState("present");
    await expect(ask(OWNER, { key: "imports.view" })).resolves.toEqual(ALLOWED);
  });

  it("refuses everyone while the module is absent, an Owner too", async () => {
    phase12.grantLevel(PERSON, "admin", { tenantId: A });
    phase12.setState("absent");

    for (const person of [OWNER, PERSON]) {
      for (const key of DATA_TOOLS_KEYS) {
        await expect(ask(person, { key })).resolves.toEqual(ABSENT);
      }
    }
  });

  it("has no module until Phase 12 delivers one", async () => {
    const today = createDataToolsAccess();

    for (const key of DATA_TOOLS_KEYS) {
      await expect(today.decide(subject(OWNER), { key })).resolves.toEqual(
        ABSENT,
      );
    }

    await expect(today.decideAsymLegalHold(subject(OWNER))).resolves.toEqual(
      ABSENT,
    );
  });

  it("asks again for every decision", async () => {
    let reads = 0;

    const counted = createDataToolsAccess({
      ...phase12.ports,
      readAccess: async (who) => {
        reads += 1;

        return await phase12.ports.readAccess(who);
      },
    });

    await counted.decide(subject(OWNER), { key: "imports.view" });
    await counted.decide(subject(OWNER), { key: "imports.view" });
    expect(reads).toBe(2);
  });
});

describe("#2548 Asym identities", () => {
  it("holds no Data Tools key, even when a grant names one", async () => {
    phase12.markAsym(PERSON);
    phase12.grantLevel(PERSON, "admin", { tenantId: A });
    phase12.grant(PERSON, "imports.switch", { tenantId: A });
    phase12.grant(PERSON, "clearance", { tenantId: A });
    phase12.join("owners", PERSON);

    await expect(allowedKeys(PERSON)).resolves.toEqual([]);

    for (const decision of DECISIONS) {
      await expect(ask(PERSON, switchDecision(decision))).resolves.toEqual(
        NOT_HELD,
      );
    }
  });

  it("answers the named legal role about its own Legal hold alone", async () => {
    phase12.markAsym(PERSON);
    await expect(access.decideAsymLegalHold(subject(PERSON))).resolves.toEqual(
      NOT_HELD,
    );

    phase12.grant(PERSON, "asym_legal_hold", { tenantId: A });
    await expect(access.decideAsymLegalHold(subject(PERSON))).resolves.toEqual(
      ALLOWED,
    );
    await expect(allowedKeys(PERSON)).resolves.toEqual([]);
    await expect(ask(PERSON, switchDecision("legal_hold"))).resolves.toEqual(
      NOT_HELD,
    );
  });

  it("gives no ministry member Asym's own Legal hold", async () => {
    phase12.grant(OWNER, "asym_legal_hold", { tenantId: A });

    await expect(access.decideAsymLegalHold(subject(OWNER))).resolves.toEqual(
      NOT_HELD,
    );
    await expect(ask(OWNER, switchDecision("legal_hold"))).resolves.toEqual(
      ALLOWED,
    );
  });
});

describe("#2548 Switch decisions", () => {
  it("covers every kind of decision", () => {
    expect(Object.keys(SWITCH_DECISIONS)).toEqual([...DECISIONS]);
  });

  it.each(DECISIONS)("%s needs Run the Switch", async (decision) => {
    const need = switchDecision(decision);
    const { [decision]: extra } = EXTRAS;

    expect(need).toEqual({
      key: "imports.switch",
      also: extra === undefined ? [] : [extra],
    });

    for (const permission of [...DATA_TOOLS_KEYS, ...(need.also ?? [])]) {
      if (permission !== "imports.switch") {
        phase12.grant(PERSON, permission, { tenantId: A });
      }
    }

    await expect(ask(PERSON, need)).resolves.toEqual(NOT_HELD);

    phase12.grant(PERSON, "imports.switch", { tenantId: A });
    await expect(ask(PERSON, need)).resolves.toEqual(ALLOWED);
  });

  it.each(DECISIONS.filter((decision) => EXTRAS[decision] !== undefined))(
    "%s also needs the permission Run the Switch never replaces",
    async (decision) => {
      await expect(ask(OWNER, { key: "imports.switch" })).resolves.toEqual(
        ALLOWED,
      );
      await expect(ask(OWNER, switchDecision(decision))).resolves.toEqual(
        NOT_HELD,
      );
    },
  );

  it("lets a key outside the Switch ask for an owner's permission too", async () => {
    const need = {
      key: "imports.run",
      also: ["record_contributions"],
    } as const;

    phase12.grantLevel(PERSON, "manage", { tenantId: A });
    await expect(ask(PERSON, need)).resolves.toEqual(NOT_HELD);

    phase12.grant(PERSON, "record_contributions", { tenantId: A });
    await expect(ask(PERSON, need)).resolves.toEqual(ALLOWED);
  });
});

describe("#2548 use of a sensitive permission", () => {
  it.each(SENSITIVE_KEYS)("records %s with identifiers only", async (key) => {
    await expect(access.use(subject(OWNER), { key })).resolves.toEqual(ALLOWED);

    expect(phase12.uses).toEqual([
      { tenantId: A, personId: OWNER, key, usedAt: NOW },
    ]);
  });

  it("records only the two identifiers of a person who arrives with more", async () => {
    const person = {
      ...subject(OWNER),
      displayName: "Ruth Baker",
      email: "ruth@example.org",
    };

    await access.use(person, { key: "imports.reverse" });

    expect(phase12.uses).toEqual([
      { tenantId: A, personId: OWNER, key: "imports.reverse", usedAt: NOW },
    ]);
  });

  it("records nothing for a question, an ordinary permission or a refusal", async () => {
    const ordinary: readonly DataToolsKey[] = [
      "imports.view",
      "imports.prepare",
      "imports.run",
    ];

    for (const key of DATA_TOOLS_KEYS) {
      await access.decide(subject(OWNER), { key });
      await access.use(subject(PERSON), { key });
    }

    for (const key of ordinary) {
      await expect(access.use(subject(OWNER), { key })).resolves.toEqual(
        ALLOWED,
      );
    }

    await access.use(subject(OWNER), switchDecision("narrowing"));
    expect(phase12.uses).toEqual([]);
  });

  it("refuses a sensitive use that cannot be recorded", async () => {
    phase12.breakAudit();

    await expect(
      access.use(subject(OWNER), { key: "imports.reverse" }),
    ).resolves.toEqual(UNAVAILABLE);
    await expect(
      access.use(subject(OWNER), { key: "imports.run" }),
    ).resolves.toEqual(ALLOWED);
  });
});

describe("#2548 who is asking", () => {
  it("takes the Tenant and the person from the signed-in request alone", () => {
    const auth = {
      tenantId: A,
      profileId: PERSON,
      role: "admin",
      email: "someone@example.test",
    };

    expect(accessSubject(auth)).toEqual({ tenantId: A, personId: PERSON });
  });

  it.each([
    { tenantId: "", profileId: PERSON },
    { tenantId: A, profileId: "someone@example.test" },
  ])("refuses a subject that is not two identifiers: %o", (auth) => {
    expect(() => accessSubject(auth)).toThrow(TypeError);
  });
});

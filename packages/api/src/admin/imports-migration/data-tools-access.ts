import { z } from "zod";

import { keysOfLevel, SENSITIVE_KEYS } from "./data-tools-levels";
import type {
  DataToolsKey,
  DataToolsLevel,
  SensitiveKey,
} from "./data-tools-levels";
import { identifier } from "./telemetry";
import type { Identifier } from "./telemetry";

export interface AccessSubject {
  readonly tenantId: Identifier;
  readonly personId: Identifier;
}

export type OwnerPermission =
  | "clearance"
  | "record_contributions"
  | "correct_giving_history"
  | "create_fields"
  | "export_records";

export type HeldPermission = DataToolsKey | OwnerPermission | "asym_legal_hold";

export interface AccessGrant {
  readonly tenantId: string;
  readonly gives:
    | { readonly level: DataToolsLevel }
    | { readonly permission: HeldPermission };
  readonly endsAt: Date | null;
  readonly revoked: boolean;
}

export type ModuleAnswer =
  | { readonly module: "absent" }
  | {
      readonly module: "present";
      readonly identity: "member" | "asym";
      readonly grants: readonly AccessGrant[];
    };

export interface AboutUse {
  readonly importId: Identifier;
  readonly operationId: Identifier;
}

export interface SensitiveUse extends AccessSubject {
  readonly key: SensitiveKey;
  readonly usedAt: Date;
  readonly about?: AboutUse;
}

export interface ExportUse extends AccessSubject {
  readonly about: AboutUse;
  readonly people: number;
}

const budgetAnswer = z.enum(["within", "step_up", "denied"]);

export type BudgetAnswer = z.output<typeof budgetAnswer>;

export interface AccessPorts {
  readonly now: () => Date;
  readonly readAccess: (subject: AccessSubject) => Promise<ModuleAnswer>;
  readonly recordSensitiveUse: (use: SensitiveUse) => Promise<void>;
  readonly charge: (use: ExportUse) => Promise<BudgetAnswer>;
}

export interface AccessNeed {
  readonly key: DataToolsKey;
  readonly also?: readonly OwnerPermission[];
}

export type AccessRefusal =
  | "module_absent"
  | "service_unavailable"
  | "not_held";

export type AccessDecision =
  | { readonly allowed: true; readonly endsAt: Date | null }
  | { readonly allowed: false; readonly reason: AccessRefusal };

export interface RightEnd {
  readonly key: DataToolsKey;
  readonly at: Date;
}

export type NeedsDecision =
  | { readonly allowed: true; readonly ends: RightEnd | null }
  | {
      readonly allowed: false;
      readonly reason: AccessRefusal;
      readonly key: DataToolsKey;
    };

export const SWITCH_DECISIONS = {
  start_switch: [],
  census_answer: [],
  disposition: [],
  attestation: [],
  plan_decision: [],
  match_decision: [],
  reconciliation_control: [],
  reconciliation_sign_off: [],
  commit: [],
  tail_closure: [],
  decommission: [],
  reassign_lead: [],
  practice_copy: [],
  legal_hold: [],
  narrowing: ["clearance"],
  money_commit: ["record_contributions"],
  history_correction: ["correct_giving_history"],
  field_creation: ["create_fields"],
} as const satisfies Readonly<Record<string, readonly OwnerPermission[]>>;

export type SwitchDecision = keyof typeof SWITCH_DECISIONS;

export const switchDecision = (decision: SwitchDecision): AccessNeed => ({
  key: "imports.switch",
  also: SWITCH_DECISIONS[decision],
});

export const accessSubject = (auth: {
  readonly tenantId: string;
  readonly profileId: string;
}): AccessSubject => ({
  tenantId: identifier(auth.tenantId),
  personId: identifier(auth.profileId),
});

const MODULE_NOT_DELIVERED: AccessPorts = {
  now: () => new Date(),
  readAccess: async () => await Promise.resolve({ module: "absent" }),
  recordSensitiveUse: async () => {
    await Promise.reject(new Error("Phase 12 has no Data Tools audit yet."));
  },
  charge: async () =>
    await Promise.reject(new Error("Phase 12 has no export budget yet.")),
};

const refuse = (reason: AccessRefusal): AccessDecision => ({
  allowed: false,
  reason,
});

const givesPermission = (
  { gives }: AccessGrant,
  permission: HeldPermission,
): boolean =>
  "level" in gives
    ? keysOfLevel(gives.level).some((key) => key === permission)
    : gives.permission === permission;

const sensitiveKey = (key: DataToolsKey): SensitiveKey | undefined =>
  SENSITIVE_KEYS.find((sensitive) => sensitive === key);

function lastEnd(grants: readonly AccessGrant[]): Date | null {
  const ends = grants.flatMap(({ endsAt }) => endsAt?.getTime() ?? []);

  return ends.length < grants.length ? null : new Date(Math.max(...ends));
}

export function createDataToolsAccess(
  ports: AccessPorts = MODULE_NOT_DELIVERED,
) {
  const liveGrants = async (
    subject: AccessSubject,
    identity: "member" | "asym",
  ) => {
    let found: ModuleAnswer;

    try {
      found = await ports.readAccess(subject);
    } catch {
      return refuse("service_unavailable");
    }

    if (found.module === "absent") {
      return refuse("module_absent");
    }

    if (found.identity !== identity) {
      return refuse("not_held");
    }

    const now = ports.now();

    const live = found.grants.filter(
      ({ tenantId, revoked, endsAt }) =>
        tenantId === subject.tenantId &&
        !revoked &&
        (endsAt === null || endsAt > now),
    );

    return { live };
  };

  const answer = async (
    subject: AccessSubject,
    identity: "member" | "asym",
    permissions: readonly HeldPermission[],
  ): Promise<AccessDecision> => {
    const found = await liveGrants(subject, identity);

    if (!("live" in found)) {
      return found;
    }

    const { live } = found;
    let endsAt: Date | null = null;

    for (const permission of permissions) {
      const held = live.filter((grant) => givesPermission(grant, permission));

      if (held.length === 0) {
        return refuse("not_held");
      }

      const end = lastEnd(held);

      if (end !== null && (endsAt === null || end < endsAt)) {
        endsAt = end;
      }
    }

    return { allowed: true, endsAt };
  };

  const decide = async (
    subject: AccessSubject,
    { key, also = [] }: AccessNeed,
  ): Promise<AccessDecision> => await answer(subject, "member", [key, ...also]);

  return {
    decide,

    decideNeeds: async (
      subject: AccessSubject,
      keys: readonly DataToolsKey[],
    ): Promise<NeedsDecision> => {
      const decisions = await Promise.all(
        keys.map(async (key) => ({ key, ...(await decide(subject, { key })) })),
      );

      const refused = decisions.flatMap((decision) =>
        decision.allowed ? [] : [decision],
      );

      const [first] = refused;

      if (first !== undefined) {
        return refused.find(({ reason }) => reason === "not_held") ?? first;
      }

      let ends: RightEnd | null = null;

      for (const decision of decisions) {
        const at = decision.allowed ? decision.endsAt : null;

        if (at !== null && (ends === null || at < ends.at)) {
          ends = { key: decision.key, at };
        }
      }

      return { allowed: true, ends };
    },

    decideManage: async (subject: AccessSubject): Promise<AccessDecision> => {
      const found = await liveGrants(subject, "member");

      if (!("live" in found)) {
        return found;
      }

      const held = found.live.filter(
        (grant) =>
          "level" in grant.gives &&
          keysOfLevel("manage").every((key) => givesPermission(grant, key)),
      );

      return held.length === 0
        ? refuse("not_held")
        : { allowed: true, endsAt: lastEnd(held) };
    },

    async use(
      subject: AccessSubject,
      need: AccessNeed,
      about?: AboutUse,
    ): Promise<AccessDecision> {
      const decision = await decide(subject, need);
      const key = sensitiveKey(need.key);

      if (!decision.allowed || key === undefined) {
        return decision;
      }

      try {
        await ports.recordSensitiveUse({
          tenantId: subject.tenantId,
          personId: subject.personId,
          key,
          usedAt: ports.now(),
          ...(about !== undefined && { about }),
        });
      } catch {
        return refuse("service_unavailable");
      }

      return decision;
    },

    decideResultsDownload: async (
      subject: AccessSubject,
    ): Promise<AccessDecision> => {
      const also = ["export_records"] as const;
      const prepares = await decide(subject, { key: "imports.prepare", also });

      return prepares.allowed || prepares.reason !== "not_held"
        ? prepares
        : await decide(subject, { key: "imports.run", also });
    },

    charge: async (use: ExportUse): Promise<BudgetAnswer | undefined> => {
      try {
        return budgetAnswer.parse(await ports.charge(use));
      } catch {
        return undefined;
      }
    },

    decideAsymLegalHold: async (
      subject: AccessSubject,
    ): Promise<AccessDecision> =>
      await answer(subject, "asym", ["asym_legal_hold"]),
  };
}

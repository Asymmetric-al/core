import { z } from "zod";

import type { OutcomeCode } from "./outcome-codes";

export const SOURCE_MODES = ["live", "test"] as const;

export const BINDING_ROLES = [
  "person_1",
  "person_2",
  "household",
  "organization",
  "contact",
] as const;

export type BindingRole = (typeof BINDING_ROLES)[number];

export const TARGET_KINDS = ["person", "household", "organization"] as const;

export type TargetKind = (typeof TARGET_KINDS)[number];

export const KIND_OF_ROLE: Readonly<Record<BindingRole, TargetKind>> = {
  person_1: "person",
  person_2: "person",
  household: "household",
  organization: "organization",
  contact: "person",
};

export interface Refused {
  readonly outcome: "refused";
  readonly code: OutcomeCode;
  readonly rowLimit?: number;
  readonly advice?: { readonly happened: string; readonly nextStep: string };
}

export const refuse = (code: OutcomeCode): Refused => ({
  outcome: "refused",
  code,
});

export interface SourceNamespace {
  readonly tenantId: string;
  readonly environment: "production" | "preview";
  readonly sourceSystem: string;
  readonly installation: string;
  readonly mode: (typeof SOURCE_MODES)[number];
}

export type NamespaceAnswer =
  | { readonly outcome: "found"; readonly namespace: SourceNamespace }
  | Refused;

export type NamespaceReader = (
  tenantId: string,
  namespaceId: string,
) => Promise<NamespaceAnswer>;

export const targetSchema = z.strictObject({
  kind: z.enum(TARGET_KINDS),
  id: z.guid(),
});

export type BindingTarget = Readonly<z.output<typeof targetSchema>>;

export interface SourceRecord {
  readonly namespace: SourceNamespace;
  readonly recordFamily: string;
  readonly sourceId: string;
}

export interface BindingKey extends SourceRecord {
  readonly bindingRole: BindingRole;
}

export interface SourceRecordBinding extends BindingKey {
  readonly target: BindingTarget;
  readonly actorId: string;
  readonly runId: string;
}

export type UntargetedBinding = Omit<SourceRecordBinding, "target">;

export type BindingCommandAnswer =
  | {
      readonly outcome: "recorded" | "existing";
      readonly binding: SourceRecordBinding;
    }
  | {
      readonly outcome: "different_target";
      readonly binding: SourceRecordBinding;
    }
  | { readonly outcome: "erased" };

export interface OwnerPorts {
  readonly bindingCommand: {
    readonly record: (
      binding: SourceRecordBinding,
    ) => Promise<BindingCommandAnswer>;
  };
  readonly bindingLookup: {
    readonly bySource: (
      source: SourceRecord,
    ) => Promise<readonly SourceRecordBinding[]>;
    readonly byTarget: (
      tenantId: string,
      targets: readonly BindingTarget[],
    ) => Promise<readonly SourceRecordBinding[]>;
  };
  readonly survivors: {
    readonly survivorOf: (
      tenantId: string,
      target: BindingTarget,
    ) => Promise<BindingTarget>;
    readonly mergedInto: (
      tenantId: string,
      survivor: BindingTarget,
    ) => Promise<readonly BindingTarget[]>;
  };
  readonly tombstones: {
    readonly isErased: (source: SourceRecord) => Promise<boolean>;
  };
  readonly moneyIdentity: {
    readonly find: (
      identity: MoneyIdentity,
    ) => Promise<{ readonly giftId: string } | undefined>;
  };
  readonly visibility: {
    readonly canSee: (
      viewer: { readonly tenantId: string; readonly actorId: string },
      target: BindingTarget,
    ) => Promise<boolean>;
  };
}

export interface MoneyIdentity {
  readonly tenantId: string;
  readonly sourceSystem: string;
  readonly installation: string;
  readonly recordFamily: string;
  readonly sourceObjectId: string;
}

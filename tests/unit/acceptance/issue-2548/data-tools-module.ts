import type {
  AccessGrant,
  AccessPorts,
  AccessSubject,
  BudgetAnswer,
  ExportUse,
  HeldPermission,
  SensitiveUse,
} from "../../../../packages/api/src/admin/imports-migration/data-tools-access";
import type { DataToolsLevel } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";

interface GrantTerms {
  readonly tenantId: string;
  readonly endsAt?: Date | null;
}

type GroupLevel = GrantTerms & { readonly level: DataToolsLevel };

const isSameUse = (known: SensitiveUse, use: SensitiveUse) =>
  use.about !== undefined &&
  known.tenantId === use.tenantId &&
  known.personId === use.personId &&
  known.key === use.key &&
  known.about?.importId === use.about.importId &&
  known.about.operationId === use.about.operationId;

export function dataToolsModule({
  ownerGroups,
  now,
}: {
  readonly ownerGroups: Readonly<Record<string, string>>;
  readonly now: Date;
}) {
  const groups = new Map<string, GroupLevel>(
    Object.entries(ownerGroups).map(([group, tenantId]) => [
      group,
      { tenantId, level: "admin" },
    ]),
  );

  const members = new Map<string, Set<string>>();
  const people = new Map<string, AccessGrant[]>();
  const asymIdentities = new Set<string>();
  const uses: SensitiveUse[] = [];
  const charges: ExportUse[] = [];

  let clock = now;
  let state: "present" | "absent" | "unavailable" = "present";
  let auditWorks = true;

  let budget = async (_use: ExportUse): Promise<BudgetAnswer> =>
    await Promise.resolve("within");

  const grantsOf = (personId: string): readonly AccessGrant[] => [
    ...(people.get(personId) ?? []),
    ...[...groups].flatMap(([group, { tenantId, level, endsAt = null }]) =>
      members.get(group)?.has(personId) === true
        ? [{ tenantId, gives: { level }, endsAt, revoked: false }]
        : [],
    ),
  ];

  const ports: AccessPorts = {
    now: () => clock,
    readAccess: async ({ personId }: AccessSubject) => {
      if (state === "unavailable") {
        throw new Error("The permission service is unavailable.");
      }

      return await Promise.resolve(
        state === "absent"
          ? { module: "absent" }
          : {
              module: "present",
              identity: asymIdentities.has(personId) ? "asym" : "member",
              grants: grantsOf(personId),
            },
      );
    },
    recordSensitiveUse: async (use) => {
      if (!auditWorks) {
        throw new Error("The audit log is unavailable.");
      }

      await Promise.resolve();

      if (!uses.some((known) => isSameUse(known, use))) {
        uses.push(use);
      }
    },
    charge: async (use) => {
      charges.push(use);

      return await budget(use);
    },
  };

  const give = (
    personId: string,
    gives: AccessGrant["gives"],
    { tenantId, endsAt }: GrantTerms,
  ) => {
    const held = people.get(personId) ?? [];
    const index = held.length;

    people.set(personId, [
      ...held,
      { tenantId, gives, endsAt: endsAt ?? null, revoked: false },
    ]);

    return {
      revoke: () => {
        people.set(
          personId,
          (people.get(personId) ?? []).map((grant, at) =>
            at === index ? { ...grant, revoked: true } : grant,
          ),
        );
      },
    };
  };

  return {
    ports,
    uses: uses as readonly SensitiveUse[],
    charges: charges as readonly ExportUse[],
    grant: (personId: string, permission: HeldPermission, terms: GrantTerms) =>
      give(personId, { permission }, terms),
    grantLevel: (personId: string, level: DataToolsLevel, terms: GrantTerms) =>
      give(personId, { level }, terms),
    giveGroup: (group: string, level: GroupLevel) => groups.set(group, level),
    join: (group: string, personId: string) => {
      members.set(group, new Set([...(members.get(group) ?? []), personId]));
    },
    leave: (group: string, personId: string) =>
      members.get(group)?.delete(personId),
    markAsym: (personId: string) => asymIdentities.add(personId),
    moveClockTo: (moment: Date) => {
      clock = moment;
    },
    setState: (next: typeof state) => {
      state = next;
    },
    setBudget: (next: typeof budget) => {
      budget = next;
    },
    breakAudit: () => {
      auditWorks = false;
    },
  };
}

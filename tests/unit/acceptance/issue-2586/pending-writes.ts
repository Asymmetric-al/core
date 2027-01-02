import type {
  ImportOwners,
  ImportWrite,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";
import type { World } from "../issue-2547/harness";

export type Snapshot = () => () => void;

interface Pending {
  readonly key: string;
  readonly importId: string;
  readonly row: number;
  readonly undo: () => void;
}

type WritePort = {
  readonly [Port in keyof ImportOwners]-?: NonNullable<
    ImportOwners[Port]
  > extends (asked: infer Asked) => Promise<object>
    ? Asked extends ImportWrite
      ? Port
      : never
    : never;
}[keyof ImportOwners];

const RECORDING: ReadonlySet<string> = new Set([
  "record_import_lost_fields",
  "record_import_outcomes",
]);

const keyOf = (tenantId: string, identity: string) => `${tenantId}/${identity}`;

export const keepMap =
  <Key, Value>(map: Map<Key, Value>): Snapshot =>
  () => {
    const before = structuredClone(map);

    return () => {
      map.clear();

      for (const [key, value] of before) {
        map.set(key, value);
      }
    };
  };

export const keepAll =
  (...parts: readonly Snapshot[]): Snapshot =>
  () => {
    const undoing = parts.map((part) => part());

    return () => {
      for (const undo of undoing) {
        undo();
      }
    };
  };

export function pendingWrites(
  owners: ImportOwners,
  snapshot: Snapshot,
  recordedRows: (importId: string) => Promise<ReadonlySet<number>>,
) {
  const pending: Pending[] = [];
  let fenceNow = "";

  const settle = async () => {
    const writes = pending.splice(0).toReversed();
    const recorded = new Map<string, ReadonlySet<number>>();
    let keepsLater = false;

    for (const { importId, row, undo } of writes) {
      const rows = recorded.get(importId) ?? (await recordedRows(importId));
      recorded.set(importId, rows);

      if (rows.has(row)) {
        keepsLater = true;
      } else if (keepsLater) {
        throw new Error("A stored row was written after one that isn't stored");
      } else {
        undo();
      }
    }
  };

  const holding =
    <Asked extends ImportWrite, Answer>(
      write: (asked: Asked) => Promise<Answer>,
    ) =>
    async (asked: Asked): Promise<Answer> => {
      const { actingPerson, fence, identity, origin } = asked;
      const under = JSON.stringify(fence);

      if (under !== fenceNow) {
        await settle();
        fenceNow = under;
      }

      pending.push({
        key: keyOf(actingPerson.tenantId, identity),
        importId: origin.importId,
        row: origin.row,
        undo: snapshot(),
      });

      return await write(asked);
    };

  const writing: Pick<ImportOwners, WritePort> = {
    addPerson: holding(owners.addPerson),
    fillInPerson: holding(owners.fillInPerson),
    replacePersonFields: holding(owners.replacePersonFields),
    clearPersonField: holding(owners.clearPersonField),
    restrictPerson: holding(owners.restrictPerson),
    restorePerson: holding(owners.restorePerson),
    addToHousehold: holding(owners.addToHousehold),
    keepOptInEvidence: holding(owners.keepOptInEvidence),
  };

  const held: ImportOwners = {
    ...owners,
    ...writing,
    writesOf: async (question) => {
      const { actingPerson, identities } = question;
      const found = await owners.writesOf(question);
      const open = new Set(pending.map(({ key }) => key));

      return found.map((write, index) =>
        open.has(keyOf(actingPerson.tenantId, identities[index] ?? ""))
          ? { outcome: "not_written" }
          : write,
      );
    },
  };

  return {
    owners: held,
    settle,
    around: (work: World): World => ({
      ...work,
      rpc: async (name, args) => {
        try {
          return await work.rpc(name, args);
        } finally {
          if (RECORDING.has(name)) {
            await settle();
          }
        }
      },
    }),
  };
}

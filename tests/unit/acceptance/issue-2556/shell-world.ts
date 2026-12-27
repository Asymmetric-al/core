import { createDataToolsArea } from "../../../../packages/api/src/admin/imports-migration/data-tools-area";
import type {
  AccessRequest,
  DataToolsPorts,
} from "../../../../packages/api/src/admin/imports-migration/data-tools-area";
import { accessSubject } from "../../../../packages/api/src/admin/imports-migration/data-tools-access";
import { checkAnyDataToolsKind } from "../../../../packages/api/src/admin/imports-migration/switch-state";
import { dataToolsModule } from "../issue-2548/data-tools-module";
import { REGISTRY, change, staff, switchOn } from "../issue-2552/harness";
import { memoryWorld } from "../issue-2552/memory-world";

export const NOW = new Date("2026-11-05T12:00:00.000Z");
export const PERSON = "11111111-1111-4111-8111-111111111111";
export const COLLEAGUE = "22222222-2222-4222-8222-222222222222";
export const IMPORT = "33333333-3333-4333-8333-333333333333";
export const FOREIGN_IMPORT = "44444444-4444-4444-8444-444444444444";
export const UNKNOWN_IMPORT = "55555555-5555-4555-8555-555555555555";

export function shellWorld() {
  const switches = memoryWorld();
  const { A, B } = switches;
  const permissions = dataToolsModule({ ownerGroups: {}, now: NOW });
  const requests: AccessRequest[] = [];

  const imports = new Map([
    [IMPORT, { tenantId: A, name: "Spring supporters" }],
    [FOREIGN_IMPORT, { tenantId: B, name: "Other ministry's file" }],
  ]);

  let accessReads = 0;

  const ports: DataToolsPorts = {
    access: {
      ...permissions.ports,
      readAccess: async (subject) => {
        accessReads += 1;

        return await permissions.ports.readAccess(subject);
      },
    },
    checkAnyKind: async (tenantId) =>
      await checkAnyDataToolsKind(
        staff(switches, tenantId),
        tenantId,
        REGISTRY,
      ),
    findImport: async (_subject, importId) =>
      await Promise.resolve(imports.get(importId)),
    accessRequests: {
      create: async (request) => {
        await Promise.resolve(requests.push(request));
      },
    },
  };

  const area = createDataToolsArea(ports);

  const subject = (personId = PERSON, tenantId = A) =>
    accessSubject({ tenantId, profileId: personId });

  return {
    A,
    B,
    area,
    ports,
    permissions,
    requests: requests as readonly AccessRequest[],
    accessReads: () => accessReads,
    subject,
    decide: async (personId = PERSON, tenantId = A) =>
      await area.decide(subject(personId, tenantId)),
    showsEntry: async (personId = PERSON, tenantId = A) =>
      await area.showsEntry(
        subject(personId, tenantId),
        await area.decide(subject(personId, tenantId)),
      ),
    turnOn: async (target: string, tenantId = A) => {
      await switchOn(switches, tenantId, target);
    },
    turnOff: async (target: string, tenantId = A) =>
      await change(switches, tenantId, target, false),
  };
}

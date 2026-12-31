import {
  assertSupabaseDatasourceAllowedForE2EBypass,
  isE2EAuthBypassEnabled,
} from "../../../packages/auth/e2e-auth";
import type { AccessRequest } from "../../../packages/api/src/admin/imports-migration/data-tools-area";
import {
  checkAnyDataToolsKind,
  parseSwitchStates,
} from "../../../packages/api/src/admin/imports-migration/switch-state";
import { dataToolsModule } from "../../unit/acceptance/issue-2548/data-tools-module";
import {
  decodeScenario,
  IMPORTS,
  SCENARIO_COOKIE,
  SECRET_VALUES,
  VALUES_TAB,
} from "./data-tools-scenario";
import type { Scenario } from "./data-tools-scenario";

import type {
  BindDataTools,
  DataToolsBinding,
} from "../../../apps/admin/features/data-tools/binding-types";

const REQUESTS = Symbol.for("asym.e2e.data-tools.requests");

const held: typeof globalThis & {
  [REQUESTS]?: Map<string, AccessRequest[]>;
} = globalThis;

const requestsOf = (id: string): AccessRequest[] => {
  held[REQUESTS] ??= new Map();
  const found = held[REQUESTS].get(id) ?? [];
  held[REQUESTS].set(id, found);

  return found;
};

function binding(scenario: Scenario): DataToolsBinding {
  const { clearedManageHolder } = scenario;
  const permissions = dataToolsModule({ ownerGroups: {}, now: new Date() });
  permissions.setState(scenario.module);

  return {
    access: {
      ...permissions.ports,
      readAccess: async (subject) => {
        const terms = { tenantId: subject.tenantId };

        if (scenario.level !== null) {
          permissions.grantLevel(subject.personId, scenario.level, terms);
        }

        for (const permission of scenario.permissions) {
          permissions.grant(subject.personId, permission, terms);
        }

        return await permissions.ports.readAccess(subject);
      },
    },
    checkAnyKind: async (tenantId) =>
      await checkAnyDataToolsKind(
        async () =>
          await Promise.resolve(
            parseSwitchStates({ data: scenario.switches, error: null }),
          ),
        tenantId,
      ),
    hasClearedManageHolder:
      clearedManageHolder === null
        ? undefined
        : async () => await Promise.resolve(clearedManageHolder),
    findImport: async (_subject, importId) =>
      await Promise.resolve(
        [
          ...Object.values(IMPORTS),
          ...(scenario.startedImport === null
            ? []
            : [{ ...scenario.startedImport, tenantId: IMPORTS.own.tenantId }]),
        ].find(({ id }) => id === importId),
      ),
    accessRequests: {
      create: async (request) => {
        await Promise.resolve(requestsOf(scenario.id).push(request));
      },
    },
    readStatus: async () => await Promise.resolve(scenario.streamedStatus),
    beforeImportRead: async () => {
      await (scenario.failImportRead
        ? Promise.reject(new Error("Forced by the e2e fault hook."))
        : Promise.resolve());
    },
    addedTabs: [
      {
        ...VALUES_TAB,
        render: async (readValues) => {
          const emails = await readValues(
            "imports.prepare",
            async () => await Promise.resolve(Object.entries(SECRET_VALUES)),
          );

          return (
            <section className="flex flex-col gap-3">
              <h2 className="font-medium">{VALUES_TAB.label}</h2>
              <p>2 people</p>
              <p>1 email needs fixing</p>
              <h3>Email</h3>
              <ul>
                {emails.shown
                  ? emails.values.map(([row, email]) => (
                      <li key={row}>{email}</li>
                    ))
                  : Object.keys(SECRET_VALUES).map((row) => (
                      <li key={row}>Hidden</li>
                    ))}
              </ul>
              <ul aria-label="Requests">
                {requestsOf(scenario.id).map(({ personId, title }) => (
                  <li key={personId}>{title}</li>
                ))}
              </ul>
            </section>
          );
        },
      },
    ],
  };
}

export const bindDataTools: BindDataTools = async (readCookie) => {
  if (!isE2EAuthBypassEnabled()) {
    return null;
  }

  assertSupabaseDatasourceAllowedForE2EBypass(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
  );

  const scenario = decodeScenario((await readCookie(SCENARIO_COOKIE)) ?? "");

  return scenario === undefined ? null : binding(scenario);
};

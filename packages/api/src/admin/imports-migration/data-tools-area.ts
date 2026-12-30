import { z } from "zod";

import { createDataToolsAccess } from "./data-tools-access";
import type { AccessPorts, AccessSubject } from "./data-tools-access";
import { DATA_TOOLS_KEYS, keysOfLevel } from "./data-tools-levels";
import type { DataToolsKey } from "./data-tools-levels";
import { DATA_TOOLS_WORDS } from "./data-tools-words";
import type { SwitchAnswer } from "./switch-state";
import { identifier } from "./telemetry";
import type { Identifier } from "./telemetry";

export type AreaDecision =
  | { readonly state: "absent" }
  | { readonly state: "no_access" }
  | { readonly state: "open"; readonly held: readonly DataToolsKey[] };

export interface FoundImport {
  readonly tenantId: string;
  readonly name: string;
}

export interface ImportIdentity {
  readonly id: Identifier;
  readonly name: string;
}

export type FindImport = (
  subject: AccessSubject,
  importId: Identifier,
) => Promise<FoundImport | undefined>;

export interface AccessRequest extends AccessSubject {
  readonly title:
    | typeof DATA_TOOLS_WORDS.accessRequest
    | typeof DATA_TOOLS_WORDS.manageRequest;
}

export interface AccessRequests {
  readonly create: (request: AccessRequest) => Promise<void>;
}

export interface DataToolsPorts {
  readonly access: AccessPorts;
  readonly checkAnyKind: (tenantId: string) => Promise<SwitchAnswer>;
  readonly hasClearedManageHolder?: (tenantId: string) => Promise<boolean>;
  readonly findImport: FindImport;
  readonly accessRequests: AccessRequests;
}

export type RequestResult = "absent" | "has_access" | "requested";

export type ValuesProjection<Values> =
  | { readonly shown: true; readonly values: Values }
  | { readonly shown: false; readonly because: "hidden" | "not_permitted" };

export interface ValuesView {
  readonly held: readonly DataToolsKey[];
  readonly hidden: boolean;
}

export async function projectValues<Values>(
  { held, hidden }: ValuesView,
  need: DataToolsKey,
  read: () => Promise<Values>,
): Promise<ValuesProjection<Values>> {
  if (!held.includes(need)) {
    return { shown: false, because: "not_permitted" };
  }

  return hidden
    ? { shown: false, because: "hidden" }
    : { shown: true, values: await read() };
}

export function createDataToolsArea(ports: DataToolsPorts) {
  const check = async (
    subject: AccessSubject,
  ): Promise<AreaDecision | { state: "unavailable" }> => {
    const found = ports.access.readAccess(subject);

    const access = createDataToolsAccess({
      ...ports.access,
      readAccess: async () => await found,
    });

    const decisions = await Promise.all(
      DATA_TOOLS_KEYS.map(async (key) => ({
        key,
        decision: await access.decide(subject, { key }),
      })),
    );

    if (
      decisions.some(
        ({ decision }) =>
          !decision.allowed && decision.reason === "service_unavailable",
      )
    ) {
      return { state: "unavailable" };
    }

    const held = decisions.flatMap(({ key, decision }) =>
      decision.allowed ? [key] : [],
    );

    if (held.length > 0) {
      return { state: "open", held };
    }

    return decisions.some(
      ({ decision }) =>
        !decision.allowed && decision.reason === "module_absent",
    )
      ? { state: "absent" }
      : { state: "no_access" };
  };

  return {
    async decide(subject: AccessSubject): Promise<AreaDecision> {
      const decision = await check(subject);

      return decision.state === "unavailable"
        ? { state: "no_access" }
        : decision;
    },

    async showsEntry(
      { tenantId }: AccessSubject,
      decision: AreaDecision,
    ): Promise<boolean> {
      if (decision.state !== "open") {
        return false;
      }

      const { on } = await ports.checkAnyKind(tenantId);

      return on;
    },

    async needsClearanceNotice(
      { tenantId }: AccessSubject,
      decision: AreaDecision,
    ): Promise<boolean> {
      if (
        decision.state !== "open" ||
        !keysOfLevel("admin").every((key) => decision.held.includes(key))
      ) {
        return false;
      }

      try {
        return (await ports.hasClearedManageHolder?.(tenantId)) === false;
      } catch {
        return false;
      }
    },

    async findImport(
      subject: AccessSubject,
      given: string,
    ): Promise<ImportIdentity | undefined> {
      if (!z.guid().safeParse(given).success) {
        return undefined;
      }

      const id = identifier(given);
      const found = await ports.findImport(subject, id);

      return found?.tenantId === subject.tenantId
        ? { id, name: found.name }
        : undefined;
    },

    async requestManageAccess(
      subject: AccessSubject,
    ): Promise<RequestResult | "unavailable"> {
      const decision = await check(subject);

      if (decision.state === "unavailable") {
        return "unavailable";
      }

      if (
        decision.state !== "open" ||
        !decision.held.includes("imports.view")
      ) {
        return "absent";
      }

      if (decision.held.includes("imports.prepare")) {
        return "has_access";
      }

      await ports.accessRequests.create({
        ...subject,
        title: DATA_TOOLS_WORDS.manageRequest,
      });

      return "requested";
    },

    async requestAccess(subject: AccessSubject): Promise<RequestResult> {
      const { state } = await check(subject);

      if (state !== "no_access" && state !== "unavailable") {
        return state === "absent" ? "absent" : "has_access";
      }

      await ports.accessRequests.create({
        ...subject,
        title: DATA_TOOLS_WORDS.accessRequest,
      });

      return "requested";
    },
  };
}

import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";
import { z } from "zod";

import { memoryWorld } from "../../unit/acceptance/issue-2552/memory-world";
import { change, switchOn } from "../../unit/acceptance/issue-2552/harness";
import {
  encodeScenario,
  SCENARIO_COOKIE,
} from "../fixtures/data-tools-scenario";
import type { Scenario } from "../fixtures/data-tools-scenario";
import { fixturePerson, signInAs, TENANTS } from "./tenant-address";

type Grants = Pick<Scenario, "level" | "permissions">;

export const PERSONAS = {
  admin: { level: "admin", permissions: [] },
  manage: { level: "manage", permissions: [] },
  manageWithGifts: { level: "manage", permissions: ["record_contributions"] },
  prepareOnly: { level: null, permissions: ["imports.prepare"] },
  runOnly: { level: null, permissions: ["imports.run"] },
  view: { level: "view", permissions: [] },
  noAccess: { level: null, permissions: [] },
  clearedReviewer: { level: "view", permissions: ["clearance"] },
} as const satisfies Record<string, Grants>;

export type Persona = keyof typeof PERSONAS;

export async function switchesWith(
  on: readonly string[],
  off: readonly string[] = [],
): Promise<Scenario["switches"]> {
  const world = memoryWorld(TENANTS.demo);

  for (const target of on) {
    await switchOn(world, TENANTS.demo, target);
  }

  for (const target of off) {
    await change(world, TENANTS.demo, target, false);
  }

  const answer = await world.backend(
    { staffOf: TENANTS.demo },
    "read_imports_switches",
    { p_tenant_id: TENANTS.demo },
  );

  if ("code" in answer) {
    throw new Error(`The switches could not be read: ${answer.code}`);
  }

  return z.json().parse(answer.data);
}

export async function setScenario(
  page: Page,
  baseURL: string,
  persona: Persona,
  changes: Partial<Scenario> = {},
): Promise<Scenario> {
  const scenario: Scenario = {
    id: randomUUID(),
    module: "present",
    level: PERSONAS[persona].level,
    permissions: [...PERSONAS[persona].permissions],
    switches: await switchesWith(["people_import"]),
    clearedManageHolder: null,
    failImportRead: false,
    startedImport: null,
    streamedStatus: null,
    ...changes,
  };

  await page.context().addCookies([
    {
      name: SCENARIO_COOKIE,
      value: encodeScenario(scenario),
      url: baseURL,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);

  return scenario;
}

export async function openAs(
  page: Page,
  baseURL: string,
  persona: Persona,
  changes: Partial<Scenario> = {},
): Promise<Scenario> {
  await signInAs(page, "admin", "demoAdmin", baseURL);

  return await setScenario(page, baseURL, persona, changes);
}

export const signedInPerson = fixturePerson("demoAdmin").userId;

import { describe, expect, it } from "vitest";

import {
  AGENT_CAPABILITIES,
  CAPABILITY_REGISTRY,
} from "../../../../packages/auth/capabilities";

const FLOORS = [
  /^people\./,
  /^permissions\./,
  /^payments\.manage_account$/,
  /^sites\.manage$/,
  /^care\.access$/,
  /^imports\.commit$/,
  /\.approve_/,
  /^contributions\.run_refunds$/,
  /^accounting\.(?!view$)/,
];

const isForPeople = (capability: string) =>
  FLOORS.some((floor) => floor.test(capability));

const registered = Object.keys(CAPABILITY_REGISTRY);

describe("AL-2310: the rights an agent may be given", () => {
  it("are a short list that starts with reading the books", () => {
    expect(AGENT_CAPABILITIES).toEqual(["accounting.view"]);
  });

  it("never hold a right that ADR-0240 keeps for people", () => {
    expect(AGENT_CAPABILITIES.filter(isForPeople)).toEqual([]);
  });

  it.each(FLOORS)("%s names at least one registered right", (floor) => {
    expect(registered.filter((name) => floor.test(name))).not.toEqual([]);
  });

  it.each([
    "people.manage_members",
    "people.erase",
    "permissions.propose_widening",
    "payments.manage_account",
    "sites.manage",
    "care.access",
    "imports.commit",
    "contributions.approve_corrections",
    "contributions.run_refunds",
    "accounting.manage_setup",
    "accounting.release",
    "accounting.open_closed_periods",
  ])("%s is a registered right that belongs to people", (name) => {
    expect(registered).toContain(name);
    expect(isForPeople(name)).toBe(true);
  });

  it("can't get another right while Core runs", () => {
    expect(() => Object.assign(AGENT_CAPABILITIES, ["sites.manage"])).toThrow(
      TypeError,
    );
  });
});

import { describe, expect, it } from "vitest";

import {
  newestFunctionBodies,
  reaches,
} from "../../helpers/newest-function-bodies";

describe("AL-2898 credential write paths", () => {
  const bodies = newestFunctionBodies();

  const writers = (pattern: RegExp) =>
    [...bodies]
      .flatMap(([name, text]) => (pattern.test(text) ? [name] : []))
      .toSorted();

  it("keeps token issue and connection closure behind one writer each", () => {
    expect(writers(/\binsert\s+into\s+authz\.agent_tokens\b/i)).toEqual([
      "private.issue_agent_token",
    ]);
    expect(writers(/\bupdate\s+authz\.agent_connections\b/i)).toEqual([
      "private.close_agent_connection",
    ]);
    expect(writers(/\binsert\s+into\s+authz\.agent_connections\b/i)).toEqual([
      "tenant_guard.exchange_agent_code",
    ]);
  });

  it.each(["exchange_agent_code", "exchange_agent_refresh"])(
    "%s has the live proof, one issuer and the same permanent end",
    (name) => {
      for (const target of [
        "tenant_guard.lock_live_agent",
        "private.agent_connection_state",
        "private.agent_home_address",
        "private.issue_agent_token",
        "private.close_agent_connection",
      ]) {
        expect(reaches(bodies, `public.${name}`, target), target).toBe(true);
      }
    },
  );

  it("revocation reaches closure without depending on a right, and maintenance never takes a queue", () => {
    const revoke = "public.end_agent_connection_by_token";
    expect(reaches(bodies, revoke, "private.close_agent_connection")).toBe(
      true,
    );
    expect(reaches(bodies, revoke, "tenant_guard.lock_live_agent")).toBe(false);
    expect(bodies.get("public.trim_agent_credentials")).toMatch(
      /for update (?:of \w+ )?skip locked/i,
    );
    expect(
      reaches(
        bodies,
        "public.trim_agent_credentials",
        "private.hold_agent_work",
      ),
    ).toBe(false);
  });
});

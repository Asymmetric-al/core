import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const read = (path: string) =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), "utf-8");

const flat = (text: string) => text.replaceAll(/\s+/g, " ").trim();

function clause(id: string): string {
  const contract = read("openspec/contracts/outbound-communications.md");
  const begin = contract.indexOf(`<!-- BEGIN CONTRACT {"id":"${id}"`);
  expect(begin).toBeGreaterThan(-1);

  return flat(
    contract.slice(begin, contract.indexOf("<!-- END CONTRACT", begin)),
  );
}

describe("AL-2671 N4 2b (issue 2877 item 26): ADR 0025 keeps the contract's recipient-authority branches", () => {
  const adr = flat(read("docs/adr/0025-producer-owned-protected-actions.md"));
  const contract = clause("78d554f2502880083119");

  it("carries the qualified Phase 28 newsletter producer exception word for word from the outbound-communications contract", () => {
    const start = contract.indexOf("The qualified Phase 28 native newsletter");
    const end = contract.indexOf("SHALL admit no arbitrary other producer.");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);

    const exception = contract.slice(
      start,
      end + "SHALL admit no arbitrary other producer.".length,
    );

    expect(adr).toContain(exception);
  });

  it("keeps one exact qualified recipient authority, the ordinary Party/contact branch and the identity branch", () => {
    expect(adr).toContain(
      "require one exact qualified recipient authority. The ordinary branch is Party/contact.",
    );
    expect(adr).toContain(
      "the identity branch added on 2026-11-29 (AL-2671 N4)",
    );
    expect(adr).toContain("the address registering a login");
  });
});

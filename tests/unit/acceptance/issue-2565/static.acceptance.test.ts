import { describe, expect, it } from "vitest";

import { renders } from "../issue-2556/route-rules";
import { confinementProblems } from "../issue-2545/source-rules";
import {
  DOMAIN,
  phase30Files,
  repositorySources,
} from "../shared/phase-30-sources";

const sources = repositorySources();
const ui = "apps/admin/features/data-tools/remembered/";
const rows = `${ui}mapping-rows.tsx`;

describe("#2565 remembered mapping boundaries", () => {
  it("sends the page of mappings to the shared responsive table", () => {
    const source = sources.get(rows) ?? "";
    expect(source).toContain(
      'import { DataTableResponsive } from "@asym/ui/components/shadcn/data-table"',
    );
    expect(renders(source, rows, "DataTableResponsive")).toBe(true);
  });

  it("includes names, headers and option decisions in the same checks for logging, traces and job dispatch", () => {
    const { modules } = phase30Files(sources);

    const paths = [
      rows,
      `${ui}mappings.tsx`,
      `${ui}mapping-api.ts`,
      `${ui}edit-mapping.tsx`,
      `${DOMAIN}mapping-routes.ts`,
      `${DOMAIN}remembered-columns.ts`,
      `${DOMAIN}mapping-answers.ts`,
    ];

    for (const file of paths) {
      expect(modules.has(file), file).toBe(true);
    }

    const changed = new Map(sources);

    const leaks = [
      [`${ui}mapping-api.ts`, "console.error(change.name);"],
      [`${DOMAIN}remembered-columns.ts`, "client.send(headers);"],
      [
        `${DOMAIN}mapping-routes.ts`,
        'import * as Sentry from "@sentry/nextjs";',
      ],
    ] as const;

    for (const [file, leak] of leaks) {
      changed.set(file, `${sources.get(file)}\n${leak}`);
    }

    const problems = confinementProblems(changed);

    for (const [file] of leaks) {
      expect(
        problems.some((problem) => problem.includes(file)),
        file,
      ).toBe(true);
    }
  });
});

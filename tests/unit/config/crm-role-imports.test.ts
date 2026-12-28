import { tmpdir } from "node:os";
import { expect, test } from "vitest";
import {
  lintSamples,
  policyFixture,
  removeFixture,
  timeout,
} from "../../fixtures/quality/launcher";

const scopes = [
  "packages/auth",
  "packages/api/src/auth",
  "packages/api/src/principal",
];

const common = [
  ...["admin", "donor", "missionary"].map(
    (app) => `import "../../../apps/${app}/index";`,
  ),
  'import "resend";',
  ...[
    "sendEmail",
    "sendTestEmail",
    "createResendClient",
    "createResendClientInstance",
  ].map((name) => `export { ${name} } from "@asym/email";`),
];

const display = [
  'import "@asym/api/crm/party-roles";',
  'import "@asym/api/admin/crm/relationship-edges";',
  'import "../crm/party-roles";',
  'import "../crm/./party-roles";',
  'import "../crm/auth/../party-roles";',
  'import "../crm/./relationship-edges";',
  'import "../crm/auth/../relationship-edges/service";',
  'export * from "../admin/crm/relationship-edges/service";',
  'import "../../api/src/crm/party-roles.ts";',
  'import "../../api/src/admin/crm/relationship-edges/service.js";',
];

const motion = ['import "motion/react";', 'import "framer-motion";'];
const publish = 'import "@asym/api/cms/publish/fulfil";';

const app = [
  'import "@asym/api/crm/client";',
  'import "@tanstack/react-table";',
];

test(
  "authorization code cannot import display reads and preserves its other import bans",
  { timeout },
  () => {
    const directory = policyFixture();

    try {
      const files = new Map<string, string>();

      for (const scope of scopes) {
        files.set(
          `${scope}/check.ts`,
          [...common, publish, ...motion, ...display].join("\n"),
        );
        files.set(
          `${scope}/check.test.ts`,
          [...common, ...app, ...motion, ...display].join("\n"),
        );
        files.set(
          `${scope}/src/cms-ui/check.tsx`,
          [...common, ...app, publish, ...display].join("\n"),
        );
      }

      const errors = lintSamples(directory, files, 1).filter(
        (row) => row.code === "eslint(no-restricted-imports)",
      );

      for (const [file, imports] of files) {
        const lines = new Set(
          errors
            .filter((row) => row.filename === file)
            .map((row) => row.labels[0]?.span.line),
        );

        expect(
          imports.split("\n").filter((_, index) => !lines.has(index + 1)),
          file,
        ).toEqual([]);
      }
    } finally {
      removeFixture(tmpdir(), directory);
    }
  },
);

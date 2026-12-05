import { fileURLToPath } from "node:url";

import { configDefaults, defineConfig } from "vitest/config";

import rootConfig from "./vitest.config.mts";

const repositoryRoot = fileURLToPath(new URL("./", import.meta.url));

export const ORACLE_INCLUDE = ["tests/oracles/**/*.oracle.ts"];

export function defineOracleConfig(workspaceConfigUrl: string) {
  return defineConfig({
    ...rootConfig,
    root: fileURLToPath(new URL("./", workspaceConfigUrl)),
    test: {
      ...rootConfig.test,
      setupFiles: [`${repositoryRoot}tests/setup/unit-env.ts`],
      include: ORACLE_INCLUDE,
      reporters: [...configDefaults.reporters],
      coverage: { enabled: false },
    },
  });
}

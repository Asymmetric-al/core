import type { MigrationHealthDeps } from "../src/health/migrations";

export type ReleaseSwitch = ReturnType<
  MigrationHealthDeps["readRelease"]
>["serveUnderPaths"];

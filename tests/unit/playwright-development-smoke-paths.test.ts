import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import SafeReporter, {
  assertSmokeArtifactDirectories,
} from "../../tests/e2e/development-smoke/safe-reporter";

import type { FullConfig, FullResult, Suite } from "@playwright/test/reporter";
import type * as Fs from "node:fs";

const mutations = vi.hoisted(() => ({
  remove: vi.fn(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Observe every recursive removal request, including nonexistent targets. Real symlinks and the workspace sentinel alone cannot prove removal was never requested.
vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof Fs>()),
  rmSync: mutations.remove,
}));

const realFs = await vi.importActual<typeof Fs>("node:fs");

afterEach(() => vi.restoreAllMocks());

function fixture() {
  vi.clearAllMocks();

  const root = realFs.mkdtempSync(
    path.join(tmpdir(), "core-smoke-alias-guard-"),
  );

  const workspace = path.join(root, "workspace");
  realFs.mkdirSync(workspace);
  realFs.writeFileSync(
    path.join(workspace, "sentinel.txt"),
    "workspace must survive",
  );
  realFs.symlinkSync(root, path.join(workspace, "alias"), "junction");
  const cwd = vi.spyOn(process, "cwd").mockReturnValue(workspace);

  return {
    root,
    workspace,
    close() {
      cwd.mockRestore();
      expect(
        realFs.readFileSync(path.join(workspace, "sentinel.txt"), "utf-8"),
      ).toBe("workspace must survive");
      realFs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function beginReporter(report: string, output: string) {
  const reporter = new SafeReporter({ outputFolder: report });
  const rootDir = process.cwd();

  const projects: FullConfig["projects"] = [
    {
      name: "smoke",
      outputDir: output,
      testDir: rootDir,
      snapshotDir: rootDir,
      testMatch: [],
      testIgnore: [],
      dependencies: [],
      grep: /.*/,
      grepInvert: null,
      ignoreSnapshots: false,
      metadata: {},
      repeatEach: 1,
      retries: 0,
      timeout: 0,
      use: {},
    },
  ];

  const config: FullConfig = {
    rootDir,
    argv: [],
    failOnFlakyTests: false,
    forbidOnly: false,
    fullyParallel: false,
    globalSetup: null,
    globalTeardown: null,
    globalTimeout: 0,
    grep: /.*/,
    grepInvert: null,
    maxFailures: 0,
    metadata: {},
    preserveOutput: "always",
    quiet: false,
    reporter: [],
    reportSlowTests: null,
    shard: null,
    tags: [],
    updateSnapshots: "none",
    updateSourceMethod: "patch",
    version: "fixture",
    webServer: null,
    workers: 1,
    projects,
    filteredProjects: projects,
  };

  const suite: Suite = {
    type: "root",
    title: "",
    suites: [],
    tests: [],
    titlePath: () => [],
    allTests: () => [],
    entries: () => [],
    project: () => undefined,
  };

  reporter.onBegin(config, suite);

  return reporter;
}

const failed: FullResult = {
  status: "failed",
  duration: 0,
  startTime: new Date(0),
};

function runReporter(report: string, output: string) {
  beginReporter(report, output).onEnd(failed);
}

describe("smoke artifact canonical path safety", () => {
  it.each([
    "output-equals-workspace",
    "report-ancestor",
    "same-new-target",
    "nested-new-report",
    "nested-new-output",
  ] as const)(
    "rejects %s through an existing symlink before requesting removal",
    (kind) => {
      const setup = fixture();

      try {
        const { root, workspace } = setup;

        const cases = {
          "output-equals-workspace": [
            path.join(root, "report"),
            path.join(workspace, "alias", "workspace"),
          ],
          "report-ancestor": [
            path.join(workspace, "alias"),
            path.join(workspace, "output"),
          ],
          "same-new-target": [
            path.join(root, "new-run"),
            path.join(workspace, "alias", "new-run"),
          ],
          "nested-new-report": [
            path.join(workspace, "alias", "new-output", "report"),
            path.join(root, "new-output"),
          ],
          "nested-new-output": [
            path.join(root, "new-report"),
            path.join(workspace, "alias", "new-report", "output"),
          ],
        } satisfies Record<typeof kind, [string, string]>;

        const [report, output] = cases[kind];
        expect(() => runReporter(report, output)).toThrow(
          "Smoke report and test-output directories must be separate run directories.",
        );
        expect(mutations.remove).not.toHaveBeenCalled();
      } finally {
        setup.close();
      }
    },
  );

  it("permits separate new run directories through a resolved parent", () => {
    const setup = fixture();

    try {
      expect(
        assertSmokeArtifactDirectories(
          path.join(setup.workspace, "new-report"),
          [path.join(setup.workspace, "alias", "new-output")],
        ),
      ).toEqual({
        reportDirectory: path.join(setup.workspace, "new-report"),
        outputDirectories: [path.join(setup.root, "new-output")],
      });
      expect(mutations.remove).not.toHaveBeenCalled();
    } finally {
      setup.close();
    }
  });

  it("rejects a dangling symlink instead of treating it as a new parent", () => {
    const setup = fixture();

    try {
      const dangling = path.join(setup.workspace, "dangling");
      realFs.symlinkSync(
        path.join(setup.root, "missing"),
        dangling,
        "junction",
      );
      expect(() =>
        runReporter(
          path.join(setup.workspace, "report"),
          path.join(dangling, "output"),
        ),
      ).toThrow(/ENOENT/);
      expect(mutations.remove).not.toHaveBeenCalled();
    } finally {
      setup.close();
    }
  });

  it("rejects an output rebound to the workspace before final cleanup", () => {
    const setup = fixture();

    try {
      const output = path.join(setup.workspace, "new-output");

      const reporter = beginReporter(
        path.join(setup.workspace, "report"),
        output,
      );

      mutations.remove.mockClear();
      realFs.symlinkSync(setup.workspace, output, "junction");
      expect(() => reporter.onEnd(failed)).toThrow(
        "Smoke report and test-output directories must be separate run directories.",
      );
      expect(mutations.remove).not.toHaveBeenCalled();
    } finally {
      setup.close();
    }
  });
});

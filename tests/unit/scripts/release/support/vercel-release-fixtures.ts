import { afterEach, assert, beforeEach, expect, vi } from "vitest";

import { runCli as runRelease } from "../../../../../scripts/release/vercel-release.mjs";
import { EXPECTED_PROJECTS } from "../../../../../scripts/verify/vercel-build-controls.mjs";

export const RELEASE_SHA = "a".repeat(40);
export const PROJECT_REF = "pnmlrbgjiqzzsthsoikm";
export const noSleep = async () => undefined;
export const silent = () => undefined;

export const urlOf = (input: URL | RequestInfo) =>
  input instanceof Request ? input.url : String(input);

export function forbidNetwork() {
  const network = vi.fn((_input: URL | RequestInfo, _init?: RequestInit) => {
    throw new Error("a test reached the network");
  });

  beforeEach(() => {
    network.mockClear();
    vi.stubGlobal("fetch", network);
  });
  afterEach(() => {
    const reached = network.mock.calls.map(([input]) => urlOf(input));
    vi.unstubAllGlobals();
    expect(reached, "a test reached the network").toEqual([]);
  });

  return network;
}

export const BYPASS_ENV = Object.freeze({
  VERCEL_ADMIN_AUTOMATION_BYPASS_SECRET: "bypass-admin",
  VERCEL_DONOR_AUTOMATION_BYPASS_SECRET: "bypass-donor",
  VERCEL_MISSIONARY_AUTOMATION_BYPASS_SECRET: "bypass-missionary",
});

export interface VercelCreateDeploymentBody {
  name: string;
  project: string;
  target: string;
  gitSource: {
    type: string;
    repoId: string;
    ref: string;
    sha: string;
  };
  build?: {
    env?: Record<string, string>;
  };
  gitMetadata?: {
    commitRef: string;
    commitSha: string;
    remoteUrl: string;
  };
  buildMachine?: string;
}

export interface RecordedVercelCall {
  path: string;
  method: string;
  body?: unknown;
}

export function isCreateDeploymentBody(
  body: unknown,
): body is VercelCreateDeploymentBody {
  if (typeof body !== "object" || body === null) {
    return false;
  }

  const gitSource = "gitSource" in body ? body.gitSource : undefined;

  return (
    "name" in body &&
    typeof body.name === "string" &&
    "project" in body &&
    typeof body.project === "string" &&
    "target" in body &&
    typeof body.target === "string" &&
    typeof gitSource === "object" &&
    gitSource !== null &&
    "repoId" in gitSource &&
    typeof gitSource.repoId === "string" &&
    "sha" in gitSource &&
    typeof gitSource.sha === "string" &&
    "ref" in gitSource &&
    typeof gitSource.ref === "string"
  );
}

export function isCreatedDeployment(value: unknown): value is { id: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "string"
  );
}

const projectSettings = (app: string, autoAssignCustomDomains = false) => {
  const project = EXPECTED_PROJECTS.find((p) => p.key === app);
  assert.isDefined(project, app);

  return {
    id: project.projectId,
    autoAssignCustomDomains,
    link: { productionBranch: "production" },
  };
};

interface FakeVercelOptions {
  autoAssign?: boolean;
  finalState?: string;
  promoteAnswers?: Record<string, number | "transport">;
}

interface FakeDeployment {
  id: string;
  projectId: string;
  target: string;
  gitSource: { type: string; repoId: string; sha: string; ref: string };
  readyState: string;
  url: string;
}

/** A fake Vercel API: every app builds to READY; records what was asked. */
export function fakeVercel({
  autoAssign = false,
  finalState = "READY",
  promoteAnswers = {},
}: FakeVercelOptions = {}) {
  const calls: RecordedVercelCall[] = [];
  let counter = 0;
  const deployments = new Map<string, FakeDeployment>();

  const call = vi.fn(
    async (
      pathname: string,
      method: RecordedVercelCall["method"] = "GET",
      body?: unknown,
    ) => {
      calls.push({ path: pathname, method, body });
      const project = /\/v9\/projects\/(prj_[A-Za-z0-9]+)/.exec(pathname)?.[1];

      if (project && method === "GET") {
        const expected = EXPECTED_PROJECTS.find((p) => p.projectId === project);
        assert.isDefined(expected, project);

        return projectSettings(expected.key, autoAssign);
      }

      if (pathname.startsWith("/v13/deployments?") && method === "POST") {
        if (!isCreateDeploymentBody(body)) {
          throw new Error("invalid deployment creation body");
        }

        const id = `dpl_${++counter}`;
        deployments.set(id, {
          id,
          projectId: body.project,
          target: body.target,
          gitSource: {
            type: "github",
            repoId: body.gitSource.repoId,
            sha: body.gitSource.sha,
            ref: body.gitSource.ref,
          },
          readyState: "QUEUED",
          url: `${body.name}-${counter}.vercel.app`,
        });

        return { id, readyState: "QUEUED" };
      }

      const read = /^\/v13\/deployments\/(dpl_\w+)\?/.exec(pathname)?.[1];

      if (read) {
        const deployment = deployments.get(read);
        assert.isDefined(deployment, read);
        deployment.readyState = finalState;

        return deployment;
      }

      const promoteId = /\/promote\/(dpl_\w+)\?/.exec(pathname)?.[1];

      if (promoteId) {
        if (!deployments.has(promoteId)) {
          throw new Error("promotion was not staged by this run");
        }

        const answer = promoteAnswers[promoteId];

        if (answer === "transport") {
          throw new Error("private transport detail");
        }

        if (answer !== undefined) {
          return new Response("private provider detail", { status: answer });
        }

        return {};
      }

      if (pathname.includes("/cancel")) {
        return {};
      }

      throw new Error(`unexpected ${method} ${pathname}`);
    },
  );

  return { call, calls };
}

/** A fake fetch for health routes, keyed by host. */
export function fakeHealth(
  bodies: Record<string, { status: number; body: unknown }>,
) {
  return vi.fn(async (input: URL | RequestInfo, _init?: RequestInit) => {
    const host = new URL(urlOf(input)).host;
    const answer = bodies[host] ?? bodies["*"];
    assert.isDefined(answer, host);

    return Response.json(answer.body, { status: answer.status });
  });
}

export const PROBE_FIXTURE_PATH = "/api/probe-fixture";

export const oneRoute = (app: string) => [
  {
    app,
    path: PROBE_FIXTURE_PATH,
    file: `apps/${app}/app${PROBE_FIXTURE_PATH}/route.ts`,
  },
];

type ReleaseOptions = NonNullable<Parameters<typeof runRelease>[3]> & {
  sleep?: (ms: number) => Promise<void>;
  routes?: typeof oneRoute;
  checkoutCommit?: () => string;
  listChangedFiles?: (commit: string) => string[];
  isAncestor?: (commit: string) => boolean;
};

export const runCli: (
  argv: string[],
  env: NodeJS.ProcessEnv,
  log?: (line: string) => void,
  options?: ReleaseOptions,
) => ReturnType<typeof runRelease> = runRelease;

interface ReleaseOverride {
  commit?: string;
  deploymentId?: string | null;
  serveUnderPaths?: boolean;
}

interface HealthOverrides {
  release?: ReleaseOverride;
  database?: { supabaseProjectRef: string; environment?: string };
  cmsPool?: string | null;
}

export const healthy = ({ release, ...overrides }: HealthOverrides = {}) => ({
  status: 200,
  body: {
    status: "ok",
    release:
      release === undefined
        ? { commit: RELEASE_SHA, serveUnderPaths: false }
        : { serveUnderPaths: false, ...release },
    database: { supabaseProjectRef: PROJECT_REF, environment: "disposable" },
    migrations: {},
    cmsPool: "runtime",
    ...overrides,
  },
});

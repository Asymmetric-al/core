import { readdirSync, readFileSync } from "node:fs";

import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

import { MIGRATION_JOBS } from "../helpers/migrate-jobs";
import {
  PINNED_SERVICE_CREDENTIALS,
  parseWorkflowSource,
} from "../helpers/workflow-yaml";

const entrySchema = z.object({
  source: z.string(),
  digest: z.string(),
  mirror: z.string(),
});

const stepSchema = z.looseObject({
  name: z.string().optional(),
  if: z.union([z.string(), z.boolean()]).optional(),
  uses: z.string().optional(),
  run: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
  "continue-on-error": z.union([z.boolean(), z.string()]).optional(),
});

const containerImageSchema = z.union([
  z.string(),
  z
    .object({
      image: z.string().optional(),
    })
    .transform((container) => String(container.image)),
]);

const serviceSchema = z.object({
  image: z.string().optional(),
  credentials: z
    .looseObject({
      username: z.string().optional(),
      password: z.string().optional(),
    })
    .optional(),
});

const jobSchema = z.object({
  permissions: z
    .union([z.string(), z.record(z.string(), z.string())])
    .optional(),
  container: containerImageSchema.optional(),
  services: z.record(z.string(), serviceSchema).optional(),
  steps: z.array(stepSchema).optional(),
});

const docSchema = z.object({
  on: z.unknown().optional(),
  permissions: z.record(z.string(), z.string()).optional(),
  jobs: z.record(z.string(), jobSchema).optional(),
});

type Step = z.infer<typeof stepSchema>;

type Job = z.infer<typeof jobSchema>;

const list = z
  .object({ images: z.array(entrySchema) })
  .parse(JSON.parse(readFileSync(".github/ci-images.json", "utf-8")));

const pullReferences = list.images.map(
  (image) => `${image.mirror}@${image.digest}`,
);

const sourceRepositories = list.images.map((image) =>
  image.source.slice(0, image.source.lastIndexOf(":")),
);

const SCRIPT = "scripts/api-contract/stack.mjs";
const read = (file: string) => readFileSync(file, "utf-8");

const workflowTexts: Record<string, string> = Object.fromEntries(
  readdirSync(".github/workflows")
    .filter((file) => /\.ya?ml$/.test(file))
    .map((file) => [file, read(`.github/workflows/${file}`)]),
);

const parse = (text: string) => docSchema.parse(parseWorkflowSource(text));

function requireWorkflowText(file: string): string {
  const text = workflowTexts[file];

  if (text === undefined) {
    throw new Error(`Missing workflow text for ${file}`);
  }

  return text;
}

function requireWorkflowJob(file: string, jobId: string): Job {
  const job = parse(requireWorkflowText(file)).jobs?.[jobId];

  if (!job) {
    throw new Error(`Missing job ${jobId} in ${file}`);
  }

  return job;
}

const scriptText = read(SCRIPT);
const clone = <T>(value: T): T => structuredClone(value);

function workflowImages(file: string, text: string) {
  const found: { at: string; image: string }[] = [];
  text.split("\n").forEach((line, index) => {
    const image = /^\s*image:\s*["']?([^"'\s#]+)/.exec(line)?.[1];

    if (image) {
      found.push({ at: `${file}:${index + 1}`, image });
    }
  });

  for (const [id, job] of Object.entries(parse(text).jobs ?? {})) {
    const at = `${file} ${id}`;

    for (const service of Object.values(job.services ?? {})) {
      found.push({ at, image: String(service?.image) });
    }

    if (job.container !== undefined) {
      found.push({
        at,
        image: job.container,
      });
    }

    for (const step of job.steps ?? []) {
      if (step.uses?.startsWith("docker://")) {
        found.push({ at, image: step.uses.slice("docker://".length) });
      }
    }
  }

  return found;
}

function workflowImageProblems(texts: Record<string, string>): string[] {
  return Object.entries(texts).flatMap(([file, text]) => [
    ...workflowImages(file, text)
      .filter(({ image }) => !pullReferences.includes(image))
      .map(
        ({ at, image }) =>
          `${at} pulls ${image}, which the list does not mirror`,
      ),
    ...sourceRepositories
      .filter((repository) => text.includes(repository))
      .map((repository) => `${file} names ${repository}`),
  ]);
}

const IMAGE_LITERAL =
  /"((?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?\/[^"\s]+|[^"\s]*postgrest?[^"\s:@]*[:@][A-Za-z0-9][^"\s]*)"/gi;

function scriptImageProblems(text: string): string[] {
  return [
    ...[...text.matchAll(IMAGE_LITERAL)].flatMap((match) => {
      const image = match[1];

      if (image === undefined || pullReferences.includes(image)) {
        return [];
      }

      return [`${SCRIPT} names ${image}`];
    }),
    ...sourceRepositories.flatMap((repository) =>
      text.includes(repository) ? [`${SCRIPT} names ${repository}`] : [],
    ),
  ];
}

function scriptPullProblems(text: string): string[] {
  const runs = [...text.matchAll(/\[\s*"run",\s*"-d",/g)];
  const problems: string[] = [];

  if (runs.length < 2) {
    problems.push("fewer than two docker run calls found");
  }

  for (const match of runs) {
    const after = text.slice(match.index + match[0].length);

    if (!/^\s*"--pull",\s*"never",/.test(after)) {
      problems.push(`docker run at offset ${match.index} may pull`);
    }
  }

  if (/\[\s*"pull"|"--pull",\s*"(?!never")/.test(text)) {
    problems.push("the script asks Docker to pull");
  }

  return problems;
}

const forkRejectStep = requireWorkflowJob("ci-integration.yml", "migrate")
  .steps?.[0];

if (!forkRejectStep) {
  throw new Error("Missing fork-reject step in ci-integration.yml migrate");
}

const FORK_REJECT = forkRejectStep;

const PORT_RESERVATION = {
  name: "Reserve PostgREST's port",
  run: "sudo sysctl -w net.ipv4.ip_local_reserved_ports=54401",
};

const TOKEN = /github\.token|secrets\./;
const REPOSITORY_CODE = /scripts\/|\.\/|\bnode\b|\bbun\b|\bbash\b|\bnpx\b/;

function registryLoginProblems(job: Job, script: string): string[] {
  const steps = job.steps ?? [];
  const problems: string[] = [];

  if (JSON.stringify(steps[0]) !== JSON.stringify(FORK_REJECT)) {
    problems.push("step 0 is not the fork-reject step of ci-integration.yml");
  }

  if (JSON.stringify(steps[1]) !== JSON.stringify(PORT_RESERVATION)) {
    problems.push("step 1 is not the port reservation alone");
  }

  const holders = steps
    .map((step, index) => ({ step, index }))
    .filter(
      ({ step }) =>
        TOKEN.test(JSON.stringify(step)) || (step.run ?? "").includes("login"),
    );

  const [holder] = holders;

  if (holders.length !== 1 || holder?.index !== 2) {
    problems.push(
      `the token must be held by step 2 alone, not steps ${holders.map(({ index }) => index).join(",")}`,
    );

    return problems;
  }

  const step = holder.step;
  const run = step.run ?? "";

  if (step.if !== undefined || step["continue-on-error"] !== undefined) {
    problems.push("the login step is conditional");
  }

  if (step.uses !== undefined) {
    problems.push("the login step uses an action");
  }

  if (REPOSITORY_CODE.test(run)) {
    problems.push("the login step runs repository code");
  }

  if (
    /(^|[^/])\b(docker|mktemp|rm)\b(?= )/m.test(
      run.replaceAll(/\/usr\/bin\/(docker|mktemp|rm)/g, ""),
    )
  ) {
    problems.push("the login step calls a tool by a relative name");
  }

  const lines = run.split("\n").map((line) => line.trim());

  const config = lines.findIndex((line) =>
    /^export DOCKER_CONFIG="\$\(\/usr\/bin\/mktemp -d\)"$/.test(line),
  );

  const trap = lines.findIndex((line) =>
    /^trap '.*\/usr\/bin\/docker logout ghcr\.io.*\/usr\/bin\/rm -rf "\$DOCKER_CONFIG".*' EXIT$/.test(
      line,
    ),
  );

  const login = lines.findIndex((line) =>
    line.endsWith(
      '| /usr/bin/docker login ghcr.io --username "$REGISTRY_USER" --password-stdin',
    ),
  );

  if (config === -1) {
    problems.push("no throwaway DOCKER_CONFIG");
  }

  if (trap === -1) {
    problems.push("no logout on every exit");
  }

  if (login === -1) {
    problems.push("no login with the token on standard input");
  }

  if (!(config < trap && trap < login)) {
    problems.push("the logout trap is not set before the login");
  }

  const pull = lines.findIndex((line) =>
    /^\/usr\/bin\/docker pull "\$POSTGREST_IMAGE"$/.test(line),
  );

  if (pull === -1) {
    problems.push("no pull of the PostgREST image");
  } else if (pull < login) {
    problems.push("the image is pulled before the login");
  }

  const pulled = String(step.env?.POSTGREST_IMAGE);

  if (!pullReferences.includes(pulled)) {
    problems.push(`it pulls ${pulled}, which the list does not mirror`);
  }

  const scripted = /export const POSTGREST_IMAGE =\s*"([^"]+)"/.exec(
    script,
  )?.[1];

  if (pulled !== scripted) {
    problems.push(`it pulls ${pulled}, not stack.mjs's ${scripted}`);
  }

  if (step.env?.REGISTRY_TOKEN !== `\${{ github.token }}`) {
    problems.push("the token is not the workflow's own");
  }

  return problems;
}

const pulls = Object.entries(workflowTexts).flatMap(([file, text]) => {
  const doc = parse(text);

  return Object.entries(doc.jobs ?? {}).flatMap(([id, job]) =>
    Object.values(job.services ?? {}).map((service) => ({
      where: `${file} ${id}`,
      doc,
      job,
      service,
    })),
  );
});

const apiContract = requireWorkflowJob("api-contract.yml", "api-contract");

describe("CI pulls its pinned images only from the organization's mirror (ruling D-16)", () => {
  it("every image a workflow runs, service, container or docker:// step, is a digest the list mirrors", () => {
    expect(workflowImageProblems(workflowTexts)).toEqual([]);
  });

  it("stack.mjs names only mirrored digests, and no other image or registry", () => {
    expect(scriptImageProblems(scriptText)).toEqual([]);
    expect(
      [...scriptText.matchAll(IMAGE_LITERAL)].map((match) => match[1]),
    ).toEqual([...pullReferences].reverse());
  });

  it("service containers pull images in exactly the known jobs", () => {
    expect(pulls.map(({ where }) => where).sort()).toEqual([
      "api-contract.yml api-contract",
      ...MIGRATION_JOBS.map((id) => `ci-integration.yml ${id}`).sort(),
      "ci-integration.yml smoke",
      "ci-integration.yml tenant-address-production",
      "ci-integration.yml test-e2e",
      "ci-integration.yml test-e2e-cms",
      "ci-integration.yml test-e2e-data-tools",
      "ci-integration.yml test-e2e-smoke",
      "ci.yml affected-cms",
      "ci.yml affected-database",
      "local-supabase.yml local-supabase",
      "qa-smoke-preview-deploy.yml preview-database",
      "release.yml database",
    ]);
  });

  it("each pulls with the workflow's own token, under packages: read and never write, with no fallback image; ci.yml gives that right to the two jobs that pull", () => {
    for (const { where, doc, job, service } of pulls) {
      expect(pullReferences, where).toContain(service.image);
      expect(service.credentials, where).toStrictEqual(
        PINNED_SERVICE_CREDENTIALS,
      );
      expect(
        {
          workflow: doc.permissions?.packages,
          job: job.permissions,
        },
        where,
      ).toStrictEqual(
        where.startsWith("ci.yml ")
          ? {
              workflow: undefined,
              job: { contents: "read", packages: "read" },
            }
          : { workflow: "read", job: undefined },
      );
    }
  });

  it("no other job of a pull-request workflow logs in to a registry in a step", () => {
    const holders = Object.entries(workflowTexts).flatMap(([file, text]) => {
      const doc = parse(text);

      if (!JSON.stringify(doc.on).includes("pull_request")) {
        return [];
      }

      return Object.entries(doc.jobs ?? {})
        .filter(([, job]) =>
          (job.steps ?? []).some(
            (step) =>
              /\b(docker|skopeo|podman|buildah|crane|oras) (auth )?login\b/.test(
                step.run ?? "",
              ) || /login-action|login@/.test(step.uses ?? ""),
          ),
        )
        .map(([id]) => `${file} ${id}`);
    });

    expect(holders).toEqual(["api-contract.yml api-contract"]);
  });
});

describe("API contract: the registry token is gone before any code of the pull request runs", () => {
  it("rejects forks, reserves its port, then logs in, pulls and logs out in one step that runs no repository code", () => {
    expect(registryLoginProblems(apiContract, scriptText)).toEqual([]);
  });

  it("checks the full step and service credentials, including fields the runner does not read", () => {
    const step = {
      name: "Load dependency",
      id: "fixture",
      with: { label: "example" },
    };

    const service = {
      credentials: { ...PINNED_SERVICE_CREDENTIALS, extra: "other" },
    };

    expect(stepSchema.parse(step)).toStrictEqual(step);
    expect(serviceSchema.parse(service)).toStrictEqual(service);
  });

  it("stack.mjs never pulls: every docker run says --pull never", () => {
    expect(scriptPullProblems(scriptText)).toEqual([]);
  });

  const editStep = (edit: (steps: Step[]) => void) => () => {
    const job = clone(apiContract);
    assert.isDefined(job.steps);
    edit(job.steps);

    return job;
  };

  const editRun = (from: string | RegExp, to: string) =>
    editStep((steps) => {
      const login = steps[2];
      assert.isDefined(login);
      const before = login.run;
      assert.isDefined(before);
      login.run = before.replace(from, to);
      expect(login.run).not.toBe(before);
    });

  it.each([
    [
      "the login after a step that runs repository code",
      editStep((steps) => {
        const [login] = steps.splice(2, 1);

        const canvas = steps.findIndex((step) =>
          (step.run ?? "").includes("canvas-prebuild"),
        );

        assert.isDefined(login);
        steps.splice(canvas + 1, 0, login);
      }),
    ],
    [
      "no fork-reject step",
      editStep((steps) => {
        steps.shift();
      }),
    ],
    [
      "repository code in the step before the login",
      editStep((steps) => {
        const reservation = steps[1];
        assert.isDefined(reservation);
        reservation.run += "\nnode scripts/api-contract/stack.mjs prepare";
      }),
    ],
    [
      "a logout only on success",
      editStep((steps) => {
        const loginStep = steps[2];
        assert.isDefined(loginStep);
        loginStep.if = "success()";
      }),
    ],
    ["no logout trap", editRun(/^trap .*\n/m, "")],
    [
      "the logout trap set after the login",
      editRun(/^(trap .*\n)(printf .*\n)/m, "$2$1"),
    ],
    [
      "docker by a relative name",
      editRun("| /usr/bin/docker login", "| docker login"),
    ],
    [
      "repository code in the login step",
      editRun(/$/, "\nnode scripts/api-contract/stack.mjs prepare"),
    ],
    ["no pull of the image", editRun(/^\/usr\/bin\/docker pull .*\n?/m, "")],
    [
      "a token in a later step",
      editStep((steps) => {
        const lastStep = steps.at(-1);
        assert.isDefined(lastStep);
        lastStep.env = { GHCR_TOKEN: `\${{ github.token }}` };
      }),
    ],
  ])("fails with %s", (_, mutated) => {
    expect(registryLoginProblems(mutated(), scriptText)).not.toEqual([]);
  });

  it.each([
    [
      "a docker run without --pull never",
      scriptText.replace(/"--pull", "never", /, ""),
    ],
    [
      "an explicit docker pull",
      scriptText.replace(
        "requireLocalImage(POSTGREST_IMAGE);\n  claimNetwork",
        'docker(["pull", POSTGREST_IMAGE]);\n  claimNetwork',
      ),
    ],
  ])("fails when stack.mjs has %s", (_, text) => {
    expect(text).not.toBe(scriptText);
    expect(scriptPullProblems(text)).not.toEqual([]);
  });
});

describe("the image pins fail when an image comes from anywhere else", () => {
  const ci = requireWorkflowText("ci-integration.yml");

  it.each([
    [
      "a service line put back to the public registry",
      ci.replace(
        "image: ghcr.io/asymmetric-al/core-ci-postgres:",
        "image: public.ecr.aws/docker/library/postgres:",
      ),
    ],
    [
      "an unpinned job container",
      ci.replace("  migrate:\n", "  migrate:\n    container: node:24\n"),
    ],
    [
      "a docker:// step",
      ci.replace(
        "      - name: Stage verified canvas prebuild\n",
        "      - uses: docker://alpine:3.20\n      - name: Stage verified canvas prebuild\n",
      ),
    ],
  ])("a workflow with %s", (_, text) => {
    expect(text).not.toBe(ci);
    expect(
      workflowImageProblems({ ...workflowTexts, "ci-integration.yml": text }),
    ).not.toEqual([]);
  });

  it.each([
    [
      "a public PostgREST image",
      "ghcr.io/asymmetric-al/core-ci-postgrest:",
      "public.ecr.aws/supabase/postgrest:",
    ],
    [
      "an unpinned fallback",
      '  "ghcr.io/asymmetric-al/core-ci-postgres:17.11-alpine@sha256:',
      '  "postgres:17.11-alpine" ?? "ghcr.io/asymmetric-al/core-ci-postgres:17.11-alpine@sha256:',
    ],
    [
      "another registry",
      '  "ghcr.io/asymmetric-al/core-ci-postgrest:',
      '  "quay.io/someone/postgrest:',
    ],
  ])("stack.mjs with %s", (_, from, to) => {
    const text = scriptText.replace(from, to);
    expect(text).not.toBe(scriptText);
    expect(scriptImageProblems(text)).not.toEqual([]);
  });
});

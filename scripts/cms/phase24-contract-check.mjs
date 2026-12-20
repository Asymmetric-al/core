import { execFileSync } from "node:child_process";
import {
  constants,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
const base = "docs/prds/sitestacker-parity";
const matrix = `${base}/phase-24-multi-site-management-traceability.md`;
const change = "openspec/changes/add-multi-site-management";

const executedCode = [
  "scripts/cms/run-local-e2e.mjs",
  "scripts/cms/phase24-contract-check.mjs",
  "scripts/verify/phase24-authority.mjs",
  "scripts/lib/invoked-directly.mjs",
];

const scope = [
  ...executedCode,
  `${base}/phase-24-*.md`,
  `${base}/phase-24-authority-contract.json`,
  "docs/ai/document-authority.md",
  change,
];

const adverseScenario = "An unresolved P24-01 contract-check fixture scenario";

function gitEnvironment() {
  // Preserve executable/OS transport only; Git overrides and credentials stay excluded.
  const env = {};

  if (process.env.PATH !== undefined) {
    env.PATH = process.env.PATH;
  }

  if (process.platform === "win32" && process.env.SystemRoot !== undefined) {
    env.SystemRoot = process.env.SystemRoot;
  }

  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_CONFIG_GLOBAL = process.platform === "win32" ? "NUL" : "/dev/null";

  return env;
}

function git(args, { bytes = false } = {}) {
  return execFileSync(
    "git",
    [
      "--no-optional-locks",
      "--no-replace-objects",
      "-c",
      "core.fsmonitor=false",
      "-C",
      root,
      ...args,
    ],
    {
      encoding: bytes ? null : "utf-8",
      maxBuffer: 4 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
      // Git identity must not be redirected by caller Git configuration or credentials.
      env: gitEnvironment(),
    },
  );
}

function ownedPath(relative) {
  if (
    path.isAbsolute(relative) ||
    relative.split("/").some((segment) => !segment || segment === "..")
  ) {
    throw new Error("contract-path");
  }

  let current = root;

  for (const segment of relative.split("/")) {
    current = path.join(current, segment);

    if (lstatSync(current).isSymbolicLink()) {
      throw new Error("contract-symlink");
    }
  }

  return current;
}

function ownedBytes(relative) {
  const filename = ownedPath(relative);
  const stat = lstatSync(filename);

  if (!stat.isFile() || stat.size > 4 * 1024 * 1024) {
    throw new Error("proof-input-type-or-size");
  }

  return readFileSync(filename, {
    flag: constants.O_RDONLY | constants.O_NOFOLLOW,
  });
}

function compareText(left, right) {
  if (left < right) {
    return -1;
  }

  return left > right ? 1 : 0;
}

function ownedFile(relative) {
  return ownedBytes(relative).toString("utf-8");
}

export async function runPhase24ContractCheck(args, executedRunnerUrl) {
  const manifest = {
    schemaVersion: 1,
    acceptanceRevision: "p24-01-v2",
    mode: "phase24-contract-check",
    runtimeProof: false,
    outcome: "failed",
    diagnostics: [],
  };

  const fail = (owner, token, code, correction, file = owner) =>
    manifest.diagnostics.push({
      file,
      line: 1,
      column: 1,
      owner,
      token,
      code,
      correction,
    });

  let scratch;

  try {
    if (
      realpathSync(fileURLToPath(executedRunnerUrl)) !==
      path.join(root, executedCode[0])
    ) {
      fail(
        "executed runner",
        executedCode[0],
        "proof-code-checkout-mismatch",
        "Execute runner, helper and validator code from the same committed checkout.",
      );
    }

    let asserted;

    for (let i = 0; i < args.length; i++) {
      if (args[i] === "--phase24-contract-check") {
        continue;
      }

      if (
        args[i] === "--candidate-sha" &&
        args[i + 1] &&
        asserted === undefined
      ) {
        asserted = args[++i];
      } else {
        fail(
          "CLI",
          args[i],
          "usage",
          "Use --phase24-contract-check [--candidate-sha <full-HEAD-SHA>].",
        );
      }
    }

    const checkout = realpathSync(git(["rev-parse", "--show-toplevel"]).trim());

    if (checkout !== root) {
      fail(
        "executed checkout",
        "checkout",
        "checkout-mismatch",
        "Run the checked-in proof runner from its own repository checkout.",
      );
    }

    const sha = git(["rev-parse", "--verify", "HEAD"]).trim();
    manifest.candidateSha = sha;

    if (
      asserted !== undefined &&
      (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(asserted) || asserted !== sha)
    ) {
      fail(
        "candidate SHA",
        asserted,
        "candidate-sha-mismatch",
        "Assert the actual full HEAD SHA of the checkout containing the executed runner.",
      );
    }

    const cleanProof = () => {
      for (const file of executedCode) {
        try {
          ownedFile(file);
        } catch {
          fail(
            file,
            file,
            "proof-code-unavailable",
            "Restore readable repository-owned proof code with no symlink path components.",
          );
        }

        const tracked = git(["ls-files", "--", file]).trim();

        if (tracked !== file) {
          fail(
            file,
            file,
            "untracked-proof-code",
            "Commit the executed proof code before binding evidence to HEAD.",
          );
        }
      }

      let authorityPaths = [];

      try {
        const catalog = JSON.parse(
          ownedFile(`${base}/phase-24-authority-contract.json`),
        );

        authorityPaths = Object.values(catalog.authorities ?? {}).filter(
          (file) =>
            typeof file === "string" &&
            /^docs\/adr\/[a-z0-9-]+\.md$/.test(file),
        );
      } catch {
        // Actual malformed contract diagnostics come from favorable validation.
      }

      // Compare working bytes directly with immutable objects, not the index's
      // stat cache. Both assume-unchanged and skip-worktree can conceal a diff.
      const entries = new Map();

      const tree = git([
        "ls-tree",
        "-r",
        "-z",
        sha,
        "--",
        ...executedCode,
        base,
        "docs/ai/document-authority.md",
        change,
        ...authorityPaths,
      ]);

      for (const entry of tree.split("\0").filter(Boolean)) {
        const separator = entry.indexOf("\t");
        const file = entry.slice(separator + 1);

        if (
          file.startsWith(`${base}/`) &&
          !(
            new RegExp(`^${base}/phase-24-.*\\.md$`).test(file) ||
            file === `${base}/phase-24-authority-contract.json`
          )
        ) {
          continue;
        }

        const [mode, type, object] = entry.slice(0, separator).split(" ");
        entries.set(file, { mode, type, object });
      }

      const required = new Set([
        ...executedCode,
        `${base}/phase-24-authority-contract.json`,
        "docs/ai/document-authority.md",
        ...authorityPaths,
        ...["proposal", "design", "tasks"].map(
          (name) => `${change}/${name}.md`,
        ),
      ]);

      for (const name of readdirSync(ownedPath(base)).sort()) {
        if (/^phase-24-.*\.md$/.test(name)) {
          required.add(`${base}/${name}`);
        }
      }

      for (const capability of readdirSync(
        ownedPath(`${change}/specs`),
      ).sort()) {
        required.add(`${change}/specs/${capability}/spec.md`);
      }

      for (const file of [
        ...new Set([...required, ...entries.keys()]),
      ].sort()) {
        const entry = entries.get(file);

        if (!entry) {
          fail(
            file,
            file,
            "proof-input-not-committed",
            "Commit this scoped proof input/code before capturing evidence for HEAD.",
          );
          continue;
        }

        if (
          entry.type !== "blob" ||
          !["100644", "100755"].includes(entry.mode)
        ) {
          fail(
            file,
            file,
            "proof-input-object-type",
            "Restore a repository-owned regular proof file in the tested commit.",
          );
          continue;
        }

        try {
          const committed = git(["cat-file", "blob", entry.object], {
            bytes: true,
          });

          if (!ownedBytes(file).equals(committed)) {
            fail(
              file,
              file,
              "proof-bytes-differ-from-head",
              "Commit or restore the actual bytes of this proof input/code to match the asserted HEAD; index suppression flags do not establish provenance.",
            );
          }
        } catch {
          fail(
            file,
            file,
            "proof-input-unavailable",
            "Restore a readable scoped proof file and its immutable HEAD object before capturing evidence.",
          );
        }
      }

      // Retain staged/mode-change diagnostics; this diff is never the byte oracle.
      const dirty = git([
        "diff",
        "--no-ext-diff",
        "--name-only",
        "-z",
        "HEAD",
        "--",
        ...scope,
        ...authorityPaths,
      ])
        .split("\0")
        .filter(Boolean)
        .sort();

      for (const file of dirty) {
        fail(
          file,
          file,
          "dirty-proof-input",
          "Commit or restore this tracked proof input/code before capturing candidate evidence.",
        );
      }

      if (git(["rev-parse", "--verify", "HEAD"]).trim() !== sha) {
        fail(
          "candidate SHA",
          sha,
          "candidate-source-changed",
          "Retry from an unchanged committed candidate.",
        );
      }
    };

    cleanProof();

    if (!manifest.diagnostics.length) {
      const { validatePhase24 } =
        await import("../verify/phase24-authority.mjs");

      const favorable = validatePhase24(root);
      manifest.inputIdentity = favorable.inputIdentity;

      if (favorable.outcome !== "valid" || favorable.diagnostics.length) {
        manifest.diagnostics.push(...favorable.diagnostics);
      } else {
        // Copy only repository-owned contract documents, never runtime data or environment files.
        const catalog = JSON.parse(
          ownedFile(`${base}/phase-24-authority-contract.json`),
        );

        const files = new Set([
          `${base}/phase-24-authority-contract.json`,
          "docs/ai/document-authority.md",
          ...Object.values(catalog.authorities),
          ...["proposal", "design", "tasks"].map(
            (name) => `${change}/${name}.md`,
          ),
        ]);

        for (const name of readdirSync(ownedPath(base)).sort()) {
          if (/^phase-24-.*\.md$/.test(name)) {
            files.add(`${base}/${name}`);
          }
        }

        for (const capability of readdirSync(
          ownedPath(`${change}/specs`),
        ).sort()) {
          files.add(`${change}/specs/${capability}/spec.md`);
        }

        const temporaryBase = realpathSync(tmpdir());

        if (
          temporaryBase === root ||
          temporaryBase.startsWith(root + path.sep)
        ) {
          throw new Error("scratch-inside-source");
        }

        scratch = mkdtempSync(path.join(tmpdir(), "phase24-contract-proof-"));

        for (const file of [...files].sort()) {
          const text = ownedFile(file);
          const destination = path.join(scratch, file);
          mkdirSync(path.dirname(destination), { recursive: true });
          writeFileSync(destination, text);
        }

        const original = readFileSync(path.join(scratch, matrix), "utf-8");
        let changedRows = 0;

        const mutated = original
          .split("\n")
          .map((line) => {
            if (!/^\|\s*US24-119\s*\|/.test(line)) {
              return line;
            }

            changedRows++;
            const cells = line.split("|");
            cells[6] = ` ${adverseScenario} `;

            return cells.join("|");
          })
          .join("\n");

        if (changedRows === 1) {
          writeFileSync(path.join(scratch, matrix), mutated);

          const adverse = validatePhase24(scratch);
          const second = validatePhase24(scratch);

          writeFileSync(path.join(scratch, matrix), original);
          const recovery = validatePhase24(scratch);
          manifest.evidence = {
            favorable,
            adverse,
            retry: { first: adverse, second },
            recovery,
          };

          if (
            adverse.outcome !== "invalid" ||
            !adverse.diagnostics.some(
              (d) =>
                d.owner === "US24-119" &&
                d.token === adverseScenario &&
                d.code === "scenario-owner",
            )
          ) {
            fail(
              "US24-119",
              adverseScenario,
              "adverse-proof-missing",
              "The isolated unresolved scenario must produce an owned failing diagnostic.",
              matrix,
            );
          }

          if (JSON.stringify(adverse) !== JSON.stringify(second)) {
            fail(
              "retry",
              "US24-119",
              "retry-drift",
              "Repeat evaluation of identical adverse bytes must agree completely.",
              matrix,
            );
          }

          if (JSON.stringify(favorable) !== JSON.stringify(recovery)) {
            fail(
              "recovery",
              matrix,
              "recovery-drift",
              "Restoring original fixture bytes must restore the exact favorable result.",
              matrix,
            );
          }

          if (
            JSON.stringify(validatePhase24(root)) !== JSON.stringify(favorable)
          ) {
            fail(
              matrix,
              matrix,
              "source-changed",
              "Retry after contract sources stop changing.",
              matrix,
            );
          }

          cleanProof();

          if (!manifest.diagnostics.length) {
            manifest.outcome = "passed";
          }
        } else {
          fail(
            "US24-119",
            "US24-119",
            "fixture-owner-missing",
            "Restore exactly one US24-119 matrix row.",
            matrix,
          );
        }
      }
    }
  } catch {
    fail(
      "repository proof",
      "phase24-contract-check",
      "proof-unavailable",
      "Use a clean committed repository checkout with readable scoped contract files and Git installed.",
    );
  } finally {
    if (scratch) {
      try {
        rmSync(scratch, { recursive: true, force: true });
      } catch {
        manifest.outcome = "failed";
        fail(
          "scratch cleanup",
          "phase24-contract-check",
          "cleanup-failed",
          "Remove the isolated proof scratch directory before retrying.",
        );
      }
    }
  }

  manifest.diagnostics.sort(
    (a, b) =>
      compareText(a.file, b.file) ||
      a.line - b.line ||
      compareText(a.code, b.code),
  );
  console.log(JSON.stringify(manifest));

  return manifest.outcome === "passed" ? 0 : 1;
}

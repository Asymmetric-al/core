import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  git,
  parseNameStatus,
  resolveQualityBase,
} from "../../scripts/lib/quality-base.mjs";
import { commentsIn } from "../../scripts/lib/read-comments.mjs";
import {
  bannedComments,
  commentKey,
  inCommentBanScope,
} from "./comment-classification.mjs";

export {
  ESLINT_DIRECTIVE,
  bannedComments,
  commentKey,
  eslintDirectiveIsRead,
  eslintDirectiveRules,
  inCommentBanScope,
} from "./comment-classification.mjs";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));

function repositoryFile(root, filename) {
  const relative = path.relative(root, path.resolve(root, filename));

  if (!relative.startsWith("..")) {
    return relative.replaceAll("\\", "/");
  }

  try {
    return path
      .relative(realpathSync(root), realpathSync(filename))
      .replaceAll("\\", "/");
  } catch {
    return relative.replaceAll("\\", "/");
  }
}

function resolveGitDirs(root) {
  try {
    const lines = git(root, [
      "rev-parse",
      "--is-inside-work-tree",
      "--git-dir",
      "--git-common-dir",
    ])
      .trim()
      .split("\n");

    if (lines[0] !== "true" || !lines[1] || !lines[2]) {
      return null;
    }

    return {
      gitDir: path.resolve(root, lines[1]),
      commonDir: path.resolve(root, lines[2]),
    };
  } catch {
    return null;
  }
}

function fileStamp(filePath) {
  try {
    const stat = statSync(filePath);

    return `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`;
  } catch {
    return "0";
  }
}

function refStamp(dirs) {
  const headPath = path.join(dirs.gitDir, "HEAD");
  const headStamp = fileStamp(headPath);
  let branchRefStamp = "0";

  try {
    const headText = readFileSync(headPath, "utf-8").trim();

    if (headText.startsWith("ref: ")) {
      const ref = headText.slice(5).trim();
      branchRefStamp = fileStamp(path.join(dirs.commonDir, ref));
    }
  } catch {
    branchRefStamp = "0";
  }

  return [
    headStamp,
    branchRefStamp,
    fileStamp(path.join(dirs.commonDir, "refs/remotes/origin/develop")),
    fileStamp(path.join(dirs.commonDir, "packed-refs")),
  ].join("|");
}

function gitBlobOid(text) {
  const buffer = Buffer.from(text, "utf-8");

  return createHash("sha1")
    .update(`blob ${buffer.length}\0`)
    .update(buffer)
    .digest("hex");
}

function listBaseBlobs(root, base) {
  const blobs = new Map();
  const output = git(root, ["ls-tree", "-r", "-z", base]);

  for (const entry of output.split("\0")) {
    if (entry === "") {
      continue;
    }

    const tab = entry.indexOf("\t");

    if (tab === -1) {
      continue;
    }

    const [mode, type, oid] = entry.slice(0, tab).split(" ");
    const file = entry.slice(tab + 1);

    if (type === "blob" && mode !== "120000" && oid && file) {
      blobs.set(file, oid);
    }
  }

  return blobs;
}

function listRenames(root, base) {
  const renames = new Map();

  for (const change of parseNameStatus(
    git(root, [
      "diff",
      "--name-status",
      "--diff-filter=R",
      "-M",
      "-l0",
      "-z",
      base,
      "--",
    ]),
  )) {
    if (change.from) {
      renames.set(change.file, change.from);
    }
  }

  return renames;
}

function resolveBase(root, env) {
  return (
    resolveQualityBase(root, {
      requested: env.COMMENT_RATCHET_BASE || undefined,
      pushedFrom: env.COMMENT_RATCHET_PUSHED_FROM,
      eventSha: env.QUALITY_RATCHET_BASE_SHA,
      requireBase: false,
    }) ??
    (() => {
      try {
        return git(root, ["rev-parse", "HEAD"]).trim() || null;
      } catch {
        return null;
      }
    })()
  );
}

function baseCommentsFor(root, state, source) {
  const oid = state.baseBlobs.get(source);

  if (!oid || !inCommentBanScope(source)) {
    return [];
  }

  const cacheKey = `${state.base}\0${oid}\0${source}`;
  const cached = state.previousByBlob.get(cacheKey);

  if (cached !== undefined) {
    return cached;
  }

  const previous = commentsIn(
    git(root, ["show", `${state.base}:${source}`]),
    source,
    {
      root,
      base: state.base,
    },
  );

  state.previousByBlob.set(cacheKey, previous);

  return previous;
}

function previousCommentsFor(root, state, file, text) {
  const baseOid = state.baseBlobs.get(file);

  if (baseOid !== undefined) {
    if (gitBlobOid(text) === baseOid) {
      return null;
    }

    return baseCommentsFor(root, state, file);
  }

  const indexStamp = fileStamp(path.join(state.dirs.gitDir, "index"));

  if (state.renames === null || state.renamesIndexStamp !== indexStamp) {
    state.renames = listRenames(root, state.base);
    state.renamesIndexStamp = indexStamp;
  }

  const renamedFrom = state.renames.get(file);

  if (renamedFrom !== undefined) {
    return baseCommentsFor(root, state, renamedFrom);
  }

  return [];
}

function addedOrReplacedComments(comments, previous) {
  const remaining = new Map();

  for (const comment of previous) {
    const key = commentKey(comment);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }

  const offending = [];

  for (const comment of comments) {
    const key = commentKey(comment);
    const available = remaining.get(key) ?? 0;

    if (available > 0) {
      remaining.set(key, available - 1);
    } else {
      offending.push(comment);
    }
  }

  return offending;
}

/**
 * @param {{ root?: string, allowance?: (file: string) => number, env?: NodeJS.ProcessEnv }} [options] - Rule options.
 */
export function createNoCommentsRule({
  root = repositoryRoot,
  allowance,
  env = process.env,
} = {}) {
  let dirs;
  let gitState;
  const previousByBlob = new Map();

  const getGitState = () => {
    if (dirs === undefined) {
      dirs = resolveGitDirs(root);
    }

    if (dirs === null) {
      return null;
    }

    const stamp = refStamp(dirs);

    if (gitState !== undefined && gitState.stamp === stamp) {
      return gitState.state;
    }

    const base = resolveBase(root, env);

    if (base === null) {
      gitState = { stamp, state: null };

      return null;
    }

    if (gitState?.state?.base === base) {
      gitState.stamp = stamp;

      return gitState.state;
    }

    const state = {
      dirs,
      base,
      baseBlobs: listBaseBlobs(root, base),
      renames: null,
      renamesIndexStamp: "",
      previousByBlob,
    };

    gitState = { stamp, state };

    return state;
  };

  /** @satisfies {import("eslint").Rule.RuleModule} */
  const rule = {
    meta: {
      type: "suggestion",
      docs: {
        description:
          "Bans new or replaced comments in first-party source compared against the git base.",
      },
      schema: [],
      messages: {
        banned:
          "Comments are banned in source. Delete it: a decision goes in an ADR, a workaround in an issue, and a restatement nowhere (docs/ai/skills/delete-comment/SKILL.md).",
        overBaseline:
          "This file has {{count}} comments and its baseline allows {{allowed}}. Comments are banned, so the count only goes down: delete the new one (docs/ai/skills/delete-comment/SKILL.md).",
        newOrReplaced:
          "New or replaced comment since the base revision. Comments are banned in source; delete it instead of adding or rewording comments (docs/ai/skills/delete-comment/SKILL.md).",
      },
    },
    create(context) {
      return {
        Program() {
          const file = repositoryFile(root, context.filename);

          if (!inCommentBanScope(file)) {
            return;
          }

          const comments = bannedComments(
            context.sourceCode.getAllComments(),
            file,
          );

          if (comments.length === 0) {
            return;
          }

          if (allowance) {
            const allowed = allowance(file);

            if (comments.length <= allowed) {
              return;
            }

            for (const comment of comments) {
              context.report({
                loc: comment.loc,
                messageId: allowed > 0 ? "overBaseline" : "banned",
                data: { count: comments.length, allowed },
              });
            }

            return;
          }

          const state = getGitState();

          if (state === null) {
            for (const comment of comments) {
              context.report({ loc: comment.loc, messageId: "banned" });
            }

            return;
          }

          const previous = previousCommentsFor(
            root,
            state,
            file,
            context.sourceCode.text,
          );

          if (previous === null) {
            return;
          }

          const offending = addedOrReplacedComments(comments, previous);

          for (const comment of offending) {
            context.report({
              loc: comment.loc,
              messageId: previous.length > 0 ? "newOrReplaced" : "banned",
            });
          }
        },
      };
    },
  };

  return rule;
}

export const noComments = createNoCommentsRule();

export const noCommentsPlugin = {
  meta: { name: "core" },
  rules: { "no-comments": noComments },
};

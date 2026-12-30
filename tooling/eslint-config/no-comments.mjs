import { realpathSync } from "node:fs";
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

function inGitWorkTree(root) {
  try {
    return git(root, ["rev-parse", "--is-inside-work-tree"]).trim() === "true";
  } catch {
    return false;
  }
}

function resolveGitDiffState(root, env) {
  if (!inGitWorkTree(root)) {
    return null;
  }

  const base =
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
    })();

  if (base === null) {
    return null;
  }

  const changed = new Map();

  for (const change of parseNameStatus(
    git(root, ["diff", "--name-status", "-M", "-l0", "-z", base, "--"]),
  )) {
    changed.set(change.file, change);
  }

  for (const file of git(root, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ]).split("\0")) {
    if (file !== "" && !changed.has(file)) {
      changed.set(file, { status: "A", file });
    }
  }

  return { base, changed, previousByFile: new Map() };
}

function previousCommentsFor(root, state, file) {
  if (state.previousByFile.has(file)) {
    return state.previousByFile.get(file);
  }

  const change = state.changed.get(file);

  if (!change) {
    return null;
  }

  const source = change.from ?? file;

  const previous =
    change.status === "A" || change.status === "C" || !inCommentBanScope(source)
      ? []
      : commentsIn(git(root, ["show", `${state.base}:${source}`]), source, {
          root,
          base: state.base,
        });

  state.previousByFile.set(file, previous);

  return previous;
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
  let gitState;

  const getGitState = () => {
    if (gitState === undefined) {
      gitState = resolveGitDiffState(root, env);
    }

    return gitState;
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

          const previous = previousCommentsFor(root, state, file);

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

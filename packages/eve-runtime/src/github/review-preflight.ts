import {
  hasBlockingSandboxFinding,
  scanEveSandboxWrite,
} from "@asym/api/eve/sandbox";
import { z } from "zod";

import { isString } from "../value-guards";

const FILES_PER_PAGE = 100;
const MAX_FILE_PAGES = 30;

const changedFilesResponse = z.array(
  z.object({
    filename: z.unknown().optional(),
    patch: z.unknown().optional(),
    previous_filename: z.unknown().optional(),
    status: z.unknown().optional(),
  }),
);

type EveGithubReviewFile = z.output<typeof changedFilesResponse>[number];

interface EveGithubReviewApi {
  request: (input: {
    method: "GET";
    path: string;
  }) => Promise<{ body: unknown }>;
}

function changedFileIsSafe(file: EveGithubReviewFile): boolean {
  const { filename, patch, status } = file;

  if (!isString(filename) || filename.length === 0 || !isString(status)) {
    return false;
  }

  if (!isString(patch)) {
    return false;
  }

  const paths = [filename];

  if (status === "renamed" || status === "copied") {
    const previousFilename = file.previous_filename;

    if (!isString(previousFilename) || previousFilename.length === 0) {
      return false;
    }

    paths.push(previousFilename);
  }

  return paths.every(
    (path) =>
      !hasBlockingSandboxFinding(scanEveSandboxWrite({ content: patch, path })),
  );
}

/**
 * Reads only GitHub's bounded changed-file metadata and patches, then rejects
 * sensitive paths or content before Eve's native channel loads the PR into a
 * model session or checks it out into the sandbox.
 */
export async function preflightEveGithubReview(input: {
  github: EveGithubReviewApi;
  owner: string;
  pullRequestNumber: number;
  repo: string;
}): Promise<boolean> {
  try {
    for (let page = 1; page <= MAX_FILE_PAGES; page += 1) {
      const response = await input.github.request({
        method: "GET",
        path: `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/pulls/${input.pullRequestNumber}/files?per_page=${FILES_PER_PAGE}&page=${page}`,
      });

      const files = changedFilesResponse.safeParse(response.body);

      if (!files.success || !files.data.every(changedFileIsSafe)) {
        return false;
      }

      if (files.data.length < FILES_PER_PAGE) {
        return true;
      }
    }
  } catch {
    return false;
  }

  // A full final page means the bounded scan did not prove that every changed
  // file was inspected.
  return false;
}

import type { GitHubJsonObject } from "eve/channels/github";

export type GithubJsonValue = GitHubJsonObject[string];

export function isString(value: unknown): value is string {
  return typeof value === "string";
}

export function isNumber(value: unknown): value is number {
  return typeof value === "number";
}

export function isObjectValue(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

export function isGithubJsonObject(
  value: GithubJsonValue | undefined,
): value is GitHubJsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

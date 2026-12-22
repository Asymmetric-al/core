import { resolveEveGithubInstallationToken } from "./credentials";
import { isObjectValue } from "../value-guards";

import type { z } from "zod";

type EveGithubRequestValue =
  | boolean
  | number
  | string
  | null
  | undefined
  | readonly EveGithubRequestValue[]
  | { readonly [key: string]: EveGithubRequestValue };

export interface EveGithubRequestBody {
  readonly [key: string]: EveGithubRequestValue;
}

export interface EveGithubResponse<T> {
  body: T;
  status: number;
}

export class EveGithubRequestError extends Error {
  readonly status: number;
  readonly resourceUnavailable: boolean;

  constructor(
    status: number,
    method: string,
    path: string,
    resourceUnavailable = false,
  ) {
    super(`GitHub ${method} ${path} failed (${status}).`);
    this.name = "EveGithubRequestError";
    this.status = status;
    this.resourceUnavailable = resourceUnavailable;
  }
}

export async function nullWhenGithubStatus<T>(
  request: Promise<T>,
  statuses: readonly number[],
): Promise<T | null> {
  try {
    return await request;
  } catch (error) {
    if (
      error instanceof EveGithubRequestError &&
      statuses.includes(error.status)
    ) {
      return null;
    }

    throw error;
  }
}

export function githubPathPart(value: string): string {
  return encodeURIComponent(value);
}

export async function eveGithubRequest<T>(
  input: {
    body?: EveGithubRequestBody;
    installationId: number;
    method: "GET" | "PATCH" | "POST" | "PUT";
    path: string;
  },
  schema: z.ZodType<T>,
): Promise<EveGithubResponse<T>> {
  const token = await resolveEveGithubInstallationToken(input.installationId);

  const response = await fetch(`https://api.github.com${input.path}`, {
    method: input.method,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "eve-asymmetric",
      "X-GitHub-Api-Version": "2026-03-10",
    },
    body: input.body ? JSON.stringify(input.body) : undefined,
  });

  const body = response.status === 204 ? null : await response.json();

  if (!response.ok) {
    const integrationDenied =
      response.status === 403 &&
      isObjectValue(body) &&
      "message" in body &&
      body.message === "Resource not accessible by integration";

    const resourceUnavailable =
      input.method === "GET" &&
      (response.status === 404 ||
        response.status === 410 ||
        integrationDenied) &&
      !response.headers.has("retry-after") &&
      response.headers.get("x-ratelimit-remaining") !== "0";

    throw new EveGithubRequestError(
      response.status,
      input.method,
      input.path,
      resourceUnavailable,
    );
  }

  const parsed = schema.safeParse(body);

  if (!parsed.success) {
    throw new Error(
      `GitHub ${input.method} ${input.path} returned an unexpected response.`,
    );
  }

  return { body: parsed.data, status: response.status };
}

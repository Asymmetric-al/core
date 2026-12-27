import type {
  APIRequestContext,
  APIResponse,
  Request,
  Response,
} from "@playwright/test";

export type OperatorNavigation =
  | "enrolment"
  | "sign-out"
  | "challenge"
  | "delisting";

export type Read = {
  navigation?: OperatorNavigation;
  documentStatus?: number;
  where: string;
  named: boolean;
  text: string | null;
  reason: string;
  readAgain?: boolean;
  noBrowserResponse?: true;
  redirected?: "sign-in" | "elsewhere";
};

export function operatorDocumentProblems(reads: Read[]) {
  const problems: string[] = [];
  const canceled = reads.filter((read) => read.noBrowserResponse);

  const redirected = reads.filter(
    (read) => read.named && read.redirected !== undefined,
  );

  if (canceled.length + redirected.length > 1) {
    problems.push("multiple operator documents canceled or redirected");
  }

  for (const read of redirected) {
    if (read.navigation !== "sign-out") {
      problems.push(
        `${read.where} (redirected ${read.documentStatus} outside sign-out)`,
      );
    }

    if (read.redirected !== "sign-in") {
      problems.push(
        `${read.where} (redirected ${read.documentStatus} away from sign-in)`,
      );
    }
  }

  for (const navigation of ["enrolment", "challenge", "delisting"] as const) {
    const status = navigation === "delisting" ? 404 : 200;

    if (
      !reads.some(
        (read) =>
          read.navigation === navigation &&
          read.documentStatus === status &&
          read.text !== null &&
          !read.readAgain,
      )
    ) {
      problems.push(`${navigation}: no delivered operator document`);
    }
  }

  return problems;
}

function redirectDestination(from: string, location: string) {
  const { origin } = new URL(from);

  return [`${origin}/login`, `${origin}/login?next=%2Foperator`].includes(
    new URL(location, from).href,
  )
    ? "sign-in"
    : "elsewhere";
}

export async function readFinishedResponse(
  response: Pick<Response, "status" | "url" | "allHeaders" | "body">,
  where: string,
  named: boolean,
): Promise<Read> {
  try {
    const documentStatus = response.status();
    const headers = await response.allHeaders();
    const answer = { where, named, documentStatus, reason: "" };

    if (
      documentStatus >= 300 &&
      documentStatus <= 399 &&
      headers.location !== undefined
    ) {
      return {
        ...answer,
        text: JSON.stringify(headers),
        redirected: redirectDestination(response.url(), headers.location),
      };
    }

    const body = (await response.body()).toString("utf-8");

    return { ...answer, text: `${JSON.stringify(headers)}\n${body}` };
  } catch (error) {
    const reason =
      error instanceof Error ? (error.message.split("\n")[0] ?? "") : "";

    return { where, named, text: null, reason };
  }
}

const NOT_REPLAYED = new Set([
  "accept-encoding",
  "connection",
  "content-length",
  "cookie",
  "host",
]);

type FailedReadRequest = Pick<
  Request,
  | "headers"
  | "method"
  | "isNavigationRequest"
  | "resourceType"
  | "failure"
  | "allHeaders"
  | "url"
> & {
  response: () => Promise<Pick<Response, "status"> | null>;
};

interface ReplayClient {
  get: (
    ...args: Parameters<APIRequestContext["get"]>
  ) => Promise<Pick<APIResponse, "status" | "body" | "headers">>;
}

function isRouteDataTheRouterAborted(
  request: FailedReadRequest,
  failure: string,
) {
  const headers = request.headers();

  return (
    request.method() === "GET" &&
    failure === "net::ERR_ABORTED" &&
    !request.isNavigationRequest() &&
    request.resourceType() === "fetch" &&
    headers.rsc === "1" &&
    headers["next-router-prefetch"] === undefined
  );
}

export async function readFailedRequest(
  api: ReplayClient,
  request: FailedReadRequest,
  where: string,
  named: boolean,
): Promise<Read> {
  const failure = request.failure()?.errorText ?? "failed";

  if (
    named &&
    failure === "net::ERR_ABORTED" &&
    request.method() === "GET" &&
    request.isNavigationRequest() &&
    request.resourceType() === "document" &&
    (await request.response()) === null
  ) {
    return {
      where,
      named,
      text: null,
      reason: failure,
      noBrowserResponse: true,
    };
  }

  if (!named || !isRouteDataTheRouterAborted(request, failure)) {
    return { where, named, text: null, reason: failure };
  }

  try {
    const sent = await request.allHeaders();

    const headers = Object.fromEntries(
      Object.entries(sent).filter(
        ([name]) => !name.startsWith(":") && !NOT_REPLAYED.has(name),
      ),
    );

    const response = await api.get(request.url(), {
      headers,
      maxRedirects: 0,
    });

    if (response.status() !== 200) {
      return {
        where,
        named: true,
        text: null,
        reason: `${failure}; read again: ${response.status()}`,
      };
    }

    const body = (await response.body()).toString("utf-8");

    return {
      where,
      named: true,
      text: `${JSON.stringify(response.headers())}\n${body}`,
      reason: "",
      readAgain: true,
    };
  } catch (error) {
    const message =
      error instanceof Error ? (error.message.split("\n")[0] ?? "") : "";

    return {
      where,
      named: true,
      text: null,
      reason: `${failure}; read again: ${message}`,
    };
  }
}

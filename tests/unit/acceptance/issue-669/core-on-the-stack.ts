import { NextRequest } from "next/server";
import { z } from "zod";

import type { AgentWithBooks } from "./agent-reads-harness";

export const CORE = "https://admin.asymmetric.al";

export const PROGRAM = {
  clientId: "https://program.example/oauth/client.json",
  host: "program.example",
  name: "Program",
  redirectUris: ["https://program.example/callback"],
};

export async function corePaths() {
  const [
    metadata,
    authorize,
    token,
    revoke,
    start,
    allow,
    end,
    agents,
    endpoint,
    places,
  ] = await Promise.all([
    import("../../../../packages/api/src/oauth/metadata"),
    import("../../../../packages/api/src/oauth/authorize"),
    import("../../../../packages/api/src/oauth/token"),
    import("../../../../packages/api/src/oauth/revoke"),
    import("../../../../packages/api/src/admin/agents/start-connection"),
    import("../../../../packages/api/src/admin/agents/allow-connection"),
    import("../../../../packages/api/src/admin/agents/end-connection"),
    import("../../../../packages/api/src/agents/database"),
    import("../../../../packages/api/src/agent-endpoint/mcp"),
    import("../../../../packages/api/src/agent-endpoint/metadata"),
  ]);

  const { lookUpVerifiedName } = await import("@asym/auth/verified-name");

  return {
    metadata: metadata.GET,
    authorize: authorize.answerAuthorizeRequest,
    token: token.POST,
    revoke: revoke.POST,
    start: start.createStartConnection({
      readDocument: async () => ({ ok: true, client: PROGRAM }),
    }),
    allow: allow.POST,
    end: end.POST,
    read: agents.readReportForAgent,
    endpoint,
    places,
    lookUpName: lookUpVerifiedName,
  };
}

export interface OpenCore {
  readonly core: Awaited<ReturnType<typeof corePaths>>;
  readonly world: AgentWithBooks;
  readonly session: string;
}

export const asAnna = (
  { world, session }: OpenCore,
  path: string,
  body: Readonly<Record<string, string | readonly string[] | null>>,
) =>
  new NextRequest(`${CORE}/api/admin/agents/${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${session}`,
      "content-type": "application/json",
      "x-asym-role-class": "staff",
      "x-asym-tenant": world.tenant,
      "x-asym-assignment": world.anna.assignment,
    },
    body: JSON.stringify(body),
  });

const nothing = () => new Response(null, { status: 404 });

async function fromCore(core: OpenCore["core"], request: Request) {
  switch (new URL(request.url).pathname) {
    case "/.well-known/oauth-authorization-server": {
      return core.metadata(request);
    }

    case "/oauth/token": {
      return await core.token(request);
    }

    case "/oauth/revoke": {
      return await core.revoke(request);
    }

    default: {
      return nothing();
    }
  }
}

async function fromWebsite(
  { endpoint, places }: OpenCore["core"],
  request: Request,
) {
  switch (new URL(request.url).pathname) {
    case "/.well-known/oauth-protected-resource": {
      return places.siteMetadata(request);
    }

    case "/.well-known/oauth-protected-resource/api/mcp": {
      return places.endpointMetadata(request);
    }

    case "/api/mcp": {
      return request.method === "POST"
        ? await endpoint.POST(request)
        : endpoint.GET(request);
    }

    default: {
      return nothing();
    }
  }
}

export async function wire(
  { core, world }: OpenCore,
  input: string | URL,
  init?: RequestInit,
): Promise<Response> {
  const request = new Request(input, init);
  const { origin, host } = new URL(request.url);
  request.headers.set("host", host);

  if (origin === CORE) {
    return await fromCore(core, request);
  }

  return origin === `https://${world.website.host}`
    ? await fromWebsite(core, request)
    : nothing();
}

async function answered<Answer>(
  response: Response,
  schema: z.ZodType<Answer>,
): Promise<Answer> {
  if (response.status !== 200) {
    throw new Error(`Core answered ${response.status}`);
  }

  return schema.parse(await response.json());
}

export async function annaAllows(open: OpenCore, page: URL) {
  const { core, world } = open;

  const consent = await core.authorize(new Request(page), {
    lookUpName: core.lookUpName,
    readPerson: async () => ({
      kind: "signed_in",
      userId: world.anna.user,
      organizationNames: new Map(),
      assignments: [
        {
          assignmentId: world.anna.assignment,
          userId: world.anna.user,
          tenantId: world.tenant,
          revision: "1",
          membershipRole: "staff",
          staffRole: null,
          isTenantAdmin: true,
        },
      ],
    }),
  });

  const { pathname, searchParams } = new URL(
    consent.headers.get("location") ?? "",
    CORE,
  );

  if (pathname !== `/${world.tenant}/settings/agents/connect`) {
    throw new Error(`Core sent the person to ${pathname}`);
  }

  const requestId = searchParams.get("core_request");
  searchParams.delete("core_request");

  const shown = await answered(
    await core.start(
      asAnna(open, "connections/start", {
        requestId,
        query: `?${searchParams}`,
      }),
    ),
    z.json(),
  );

  const { location } = await answered(
    await core.allow(
      asAnna(open, "connections/allow", {
        requestId,
        agentId: world.agent.id,
        legalEntityId: world.north,
        capabilities: ["accounting.view"],
      }),
    ),
    z.object({ location: z.string() }),
  );

  return { connection: requestId, shown, back: new URL(location) };
}

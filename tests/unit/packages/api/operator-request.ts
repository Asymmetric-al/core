import { z } from "zod";
import { createAuthRequests } from "../../auth/next-auth-request";

interface Operator {
  id: string;
  email: string;
}

interface Provider {
  user: Operator;
  level?: () => string;
  readUser?: () => Promise<{
    data: { user: Operator | null };
    error: { status: number } | null;
  }>;
  factors: () => Promise<unknown[]>;
  command?: (
    fn: string,
    args?: unknown,
  ) => Promise<{ data: unknown; error: unknown }>;
  enroll?: () => Promise<{ data: unknown }>;
  unenroll?: (input: { factorId: string }) => Promise<{ error: null }>;
  refresh?: () => Promise<{ error: null }>;
  verify?: (input: { factorId: string; code: string }) => Promise<{
    error: { code?: string; message?: string; status?: number } | null;
  }>;
}

function encode(value: Record<string, string | number | Operator>) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

export function operatorRequests(provider: Provider) {
  const requests = createAuthRequests();

  const tokens = new Map<
    string,
    {
      reads: number;
      challenge: string | null;
      path: string;
      visitor: string | null;
      refreshToken: string;
    }
  >();

  const refreshTokens = new Map<string, string>();
  const rejected: unknown[] = [];
  const forwarded: string[] = [];

  function handle(handler: (request: Request) => Promise<Response>) {
    return (request: Request) => {
      const url = new URL(request.url);
      const headers = new Headers(request.headers);

      const project = new URL(
        z.string().parse(process.env.NEXT_PUBLIC_SUPABASE_URL),
      ).hostname.split(".")[0];

      const token = [
        encode({ alg: "HS256", typ: "JWT" }),
        encode({
          aal: provider.level?.() ?? "aal1",
          sub: provider.user.id,
          sequence: tokens.size,
        }),
        "b2ZmbGluZQ",
      ].join(".");

      const refreshToken = `operator-refresh-${tokens.size + 1}`;

      tokens.set(token, {
        refreshToken,
        reads: 0,
        challenge: null,
        path: url.pathname,
        visitor: headers.get("x-forwarded-for"),
      });

      refreshTokens.set(refreshToken, token);

      const session = {
        access_token: token,
        refresh_token: refreshToken,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: provider.user,
      };

      headers.set(
        "cookie",
        `__Host-sb-${project}-auth-token=base64-${encode(session)}`,
      );

      return requests.inRequest(request, handler, headers);
    };
  }

  async function respond(request: Request): Promise<Response | null> {
    const url = new URL(request.url);
    const { pathname } = url;
    const token = request.headers.get("authorization")?.slice("Bearer ".length);
    const session = token ? tokens.get(token) : undefined;

    const refreshing =
      pathname === "/auth/v1/token" &&
      url.search === "?grant_type=refresh_token";

    if (!session && !refreshing) {
      return null;
    }

    if (
      url.origin !== process.env.NEXT_PUBLIC_SUPABASE_URL ||
      request.headers.has("x-asym-tenant") ||
      request.headers.has("x-asym-assignment") ||
      (!refreshing && url.search)
    ) {
      throw new Error("Unexpected operator scope");
    }

    const visitor = request.headers.get("sb-forwarded-for");
    const forwardedKey = process.env.SUPABASE_SECRET_KEY;

    if (refreshing && request.method === "POST" && provider.refresh) {
      const { refresh_token } = z
        .strictObject({ refresh_token: z.string() })
        .parse(await request.json());

      const accessToken = refreshTokens.get(refresh_token);

      if (
        !accessToken ||
        request.headers.get("authorization") !==
          `Bearer ${forwardedKey ?? "test-anon-key"}`
      ) {
        throw new Error("Unexpected operator refresh");
      }

      refreshTokens.delete(refresh_token);
      await provider.refresh();

      return Response.json({
        access_token: accessToken,
        refresh_token,
        expires_in: 3600,
        token_type: "bearer",
        user: provider.user,
      });
    }

    if (
      !session ||
      request.headers.get("authorization") !== `Bearer ${token}`
    ) {
      throw new Error("Unexpected operator token");
    }

    if (
      pathname.startsWith("/auth/v1/") &&
      forwardedKey &&
      session.visitor &&
      (visitor !== session.visitor ||
        request.headers.get("apikey") !== forwardedKey)
    ) {
      throw new Error("Missing operator visitor");
    }

    if (pathname === "/auth/v1/user" && request.method === "GET") {
      session.reads += 1;

      if (session.reads === 1 && visitor) {
        forwarded.push(visitor);
      }

      const list =
        session.reads > 1 &&
        !session.path.endsWith("/history") &&
        !(session.path.endsWith("/mfa") && session.reads === 3);

      if (list) {
        return Response.json({
          ...provider.user,
          factors: await provider.factors(),
        });
      }

      const answer = await provider.readUser?.();

      if (answer?.error) {
        return Response.json(
          { message: "Service Unavailable" },
          { status: answer.error.status },
        );
      }

      if (answer && !answer.data.user) {
        return Response.json({ message: "Signed out" }, { status: 401 });
      }

      return Response.json(answer?.data.user ?? provider.user);
    }

    if (request.method === "POST" && pathname.startsWith("/rest/v1/rpc/")) {
      const fn = pathname.slice("/rest/v1/rpc/".length);
      const args = z.record(z.string(), z.json()).parse(await request.json());

      if (
        fn === "caller_is_platform_operator" &&
        !provider.command &&
        !Object.keys(args).length
      ) {
        return Response.json(true);
      }

      if (
        provider.command &&
        [
          "platform_operator_session",
          "platform_eve_history",
          "caller_is_platform_operator",
        ].includes(fn)
      ) {
        const answer = await (Object.keys(args).length
          ? provider.command(fn, args)
          : provider.command(fn));

        return Response.json(answer.error ?? answer.data, {
          status: answer.error === null ? 200 : 400,
        });
      }
    }

    if (
      request.method === "POST" &&
      pathname === "/auth/v1/factors" &&
      provider.enroll
    ) {
      z.object({
        factor_type: z.literal("totp"),
        friendly_name: z.string(),
        issuer: z.string(),
      }).parse(await request.json());

      return Response.json((await provider.enroll()).data);
    }

    const factor =
      /^\/auth\/v1\/factors\/([\w-]+)(?:\/(challenge|verify))?$/.exec(pathname);

    if (factor?.[1]) {
      const factorId = factor[1];

      if (!factor[2] && request.method === "DELETE" && provider.unenroll) {
        await provider.unenroll({ factorId });

        return Response.json({ id: factorId });
      }

      if (provider.verify && request.method === "POST") {
        if (factor[2] === "challenge" && !session.challenge) {
          session.challenge = factorId;

          return Response.json({
            id: "offline-challenge",
            type: "totp",
            expires_at: Math.floor(Date.now() / 1000) + 60,
          });
        }

        if (factor[2] === "verify" && session.challenge === factorId) {
          session.challenge = null;

          const { code } = z
            .strictObject({
              code: z.string(),
              challenge_id: z.literal("offline-challenge"),
            })
            .parse(await request.json());

          const { error } = await provider.verify({ factorId, code });

          if (error) {
            return Response.json(
              {
                code: error.code,
                error_code: error.code,
                message: error.message ?? "Refused",
              },
              { status: error.status ?? 422 },
            );
          }

          return Response.json({
            access_token: token,
            refresh_token: session.refreshToken,
            expires_in: 3600,
            token_type: "bearer",
            user: provider.user,
          });
        }
      }
    }

    throw new Error(
      `Unexpected operator provider call ${request.method} ${pathname}`,
    );
  }

  async function dispatch(request: Request) {
    try {
      return await respond(request);
    } catch (error) {
      rejected.push(error);
      throw error;
    }
  }

  async function settle() {
    await requests.settle();

    const unfinished = [...tokens.values()].some(
      (session) => session.challenge !== null,
    );

    tokens.clear();
    refreshTokens.clear();
    forwarded.length = 0;

    if (rejected.length) {
      throw new AggregateError(
        rejected.splice(0),
        "Unexpected operator provider request",
      );
    }

    if (unfinished) {
      throw new Error("Unexpected unfinished operator challenge");
    }
  }

  return { handle, dispatch, settle, forwarded };
}

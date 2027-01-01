import { AssignmentWatch } from "@asym/database/assignment-watch";
import { FragmentHistory } from "@asym/ui/components/fragment-history";
import { AgentBridge } from "@asym/ui/components/primitives/agent-bridge";
import { ScopeReloadNotices } from "@asym/ui/components/scope-reload-notices";
import { buttonVariants } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@asym/ui/components/shadcn/card";
import { StaffIdleLimitFromRequest } from "@asym/ui/components/staff-idle-limit-from-request";
import config from "@payload-config";
import "@payloadcms/next/css";
import { RootProviders } from "@payloadcms/ui";
import { RenderServerComponent } from "@payloadcms/ui/elements/RenderServerComponent";
import { getRootLayoutData } from "@payloadcms/ui/layouts/Root/getRootLayoutData";
import { headers as nextHeaders } from "next/headers";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { connection } from "next/server";
import {
  createPayloadRequest,
  executeAuthStrategies,
  getAccessResults,
  getLocalI18n,
  getPayload,
  getRequestLanguage,
  parseCookies,
} from "payload";
import "@/src/styles/payloadStyles.css";

import { importMap } from "./web-studio/importMap";

import type { PayloadRequest, ServerFunctionClient } from "payload";

import { isPlainObject, isString } from "@/lib/value-guards";
import {
  assertPayloadDatabaseConfiguration,
  PayloadDatabaseConfigurationError,
} from "@/src/cms/payload-database-config";
import { NextRouterAdapter } from "@/src/cms/payload-next-router-adapter";
import { requireWebStudioAccess } from "@/src/cms/web-studio-access";
import { studioListArguments } from "@/src/cms/web-studio-list-query";
import { runNamedServerFunction } from "@/src/cms/web-studio-server-function";
import { webStudioServerFunctions } from "@/src/cms/web-studio-server-functions";
import { WEB_STUDIO_AGENT_PERMISSIONS } from "@/src/cms-ui/web-studio/agent-permissions";
import { WebStudioUnavailable } from "@/src/cms-ui/web-studio/shell/web-studio-unavailable";
import { MissionControlLink } from "@/src/cms-ui/web-studio/shell/mission-control-link";
import { WebStudioDocument } from "@/src/cms-ui/web-studio/shell/web-studio-document";

type Props = {
  children: React.ReactNode;
};

type PayloadConfig = Awaited<typeof config>;

const serverFunction: ServerFunctionClient = async (args) => {
  "use server";

  try {
    // Only for the document rendered for the organization the cookie selects
    // now; any other is refused before Payload runs (JC2).
    return await runNamedServerFunction(args, async () => {
      const { handleServerFunctions } =
        await import("@payloadcms/next/layouts");

      return await handleServerFunctions({
        ...studioListArguments(args),
        config,
        importMap,
        // form-state without document locks (council C3; document-locks.ts).
        serverFunctions: webStudioServerFunctions,
      });
    });
  } catch (error: unknown) {
    const name =
      isPlainObject(args) && "name" in args && isString(args.name)
        ? args.name
        : "unknown";

    // Payload UI catches server-function failures and does `console.error(_err)`.
    // A rejection with `undefined` surfaces as a useless "undefined" in the Next overlay.
    if (error === undefined) {
      throw new Error(
        `[Payload] Server function "${name}" failed: rejection was undefined (often dev-only: streaming / Turbopack / aborted RSC). Check the dev server terminal for the underlying stack.`,
        { cause: error },
      );
    }

    throw error;
  }
};

function WebStudioDatabaseConfigurationError() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background p-6 text-foreground">
      <Card className="w-full max-w-lg">
        <CardHeader>
          <p className="text-sm font-medium text-muted-foreground">
            Web Studio
          </p>
          <h1 className="text-2xl font-semibold tracking-tight">
            Web Studio can’t open right now
          </h1>
          <CardDescription>
            Web Studio needs a setup change before it can open. Ask your
            administrator to check the setup, then try again.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-3">
          <Link className={buttonVariants()} href="/web-studio">
            Try again
          </Link>
          <MissionControlLink
            className={buttonVariants({ variant: "outline" })}
          >
            Back to Mission Control
          </MissionControlLink>
        </CardContent>
      </Card>
    </main>
  );
}

function renderNestedPayloadProviders({
  children,
  permissions,
  providers,
  req,
}: {
  children: React.ReactNode;
  permissions: Awaited<ReturnType<typeof getAccessResults>>;
  providers: NonNullable<PayloadConfig["admin"]["components"]>["providers"];
  req: PayloadRequest;
}): React.ReactNode {
  if (!providers || providers.length === 0) {
    return children;
  }

  return RenderServerComponent({
    clientProps: {
      children:
        providers.length > 1
          ? renderNestedPayloadProviders({
              children,
              permissions,
              providers: providers.slice(1),
              req,
            })
          : children,
    },
    Component: providers[0],
    importMap,
    serverProps: {
      i18n: req.i18n,
      payload: req.payload,
      permissions,
      user: req.user,
    },
  });
}

function renderPayloadProviders({
  children,
  permissions,
  req,
}: {
  children: React.ReactNode;
  permissions: Awaited<ReturnType<typeof getAccessResults>>;
  req: PayloadRequest;
}) {
  const providers = req.payload.config.admin.components?.providers;

  if (!Array.isArray(providers) || providers.length === 0) {
    return children;
  }

  return renderNestedPayloadProviders({
    children,
    permissions,
    providers,
    req,
  });
}

async function PayloadEmbeddedShell({ children }: Props) {
  // `(payload)` deliberately stays outside `(app)`: Payload's import-map
  // generator only resolves `app/(payload)/<adminRoute>/`, so moving this group
  // breaks `generate:importmap`. That means the `(app)` layout's gate does not
  // cover these routes. Web Studio works in the organization its signed
  // cookie selects (plan 5.2): `proxy.ts` decides that before the page shell,
  // and this gate decides it again, from the person's live staff rows, and
  // gives the document the tenant and row it is rendered for.
  const headerStore = await nextHeaders();
  const gatePathname = headerStore.get("x-asym-pathname") ?? "/web-studio";
  const search = headerStore.get("x-asym-web-studio-search") ?? "";
  const access = await requireWebStudioAccess(gatePathname + search);

  try {
    assertPayloadDatabaseConfiguration();
  } catch (error) {
    if (error instanceof PayloadDatabaseConfigurationError) {
      console.error(error);

      return <WebStudioDatabaseConfigurationError />;
    }

    throw error;
  }

  const parsedCookies = parseCookies(headerStore);

  const payload = await getPayload({
    config,
    importMap,
  });

  const languageCode = getRequestLanguage({
    config: payload.config,
    cookies: parsedCookies,
    headers: headerStore,
  });

  const i18n = await getLocalI18n({
    config: payload.config,
    language: languageCode,
  });

  const { responseHeaders, user } = await executeAuthStrategies({
    headers: headerStore,
    payload,
  });

  const req = await createPayloadRequest({
    payload,
    req: {
      headers: headerStore,
      host: headerStore.get("host") ?? undefined,
      i18n,
      responseHeaders,
      user,
    },
  });

  const permissions = await getAccessResults({ req });

  if (!permissions.canAccessAdmin) {
    return <WebStudioUnavailable />;
  }

  const data = await getRootLayoutData({
    cookies: parsedCookies,
    importMap,
    permissions,
    req,
    user: req.user,
  });

  return (
    <RootProviders
      RouterAdapter={NextRouterAdapter}
      data={data}
      serverFunction={serverFunction}
    >
      {/* eslint-disable-next-line shadcn/no-inline-styles -- TODO(integrate-design-system-lint): Payload requires this CSS layer order before its providers render. */}
      <style>@layer payload-default, payload;</style>
      {/* The app's view of the reload notice, as in Mission Control's root
          layout, for a Web Studio scope that is refused or retired (check of
          the fix lists, JR14). */}
      <ScopeReloadNotices>
        <WebStudioDocument
          scope={access.scope}
          organization={access.organization}
        >
          <AssignmentWatch />
          <StaffIdleLimitFromRequest appName="Mission Control" holdTypedWork />
          {renderPayloadProviders({
            children,
            permissions,
            req,
          })}
        </WebStudioDocument>
      </ScopeReloadNotices>
    </RootProviders>
  );
}

/**
 * Block: the Payload admin resolves auth, access rules and nav preferences
 * before it can render `children` at all, so there is nothing to lift into a
 * static shell — a boundary here would only produce an empty one.
 */
export const instant = false;

/** The shell can never hold segment data here, so don't spend a prefetch on it. */
export const prefetch = "force-disabled";

export default async function PayloadLayout({ children }: Props) {
  // Web Studio has no static shell; reach request time before rendering Payload.
  await connection();

  return (
    <>
      <FragmentHistory />
      <PayloadEmbeddedShell>{children}</PayloadEmbeddedShell>
      {/* Web Studio renders outside Mission Control's shell, so it mounts
          its own agent bridge: one per document, granting only a move in the
          View menu's column order. */}
      <AgentBridge allow={WEB_STUDIO_AGENT_PERMISSIONS} />
    </>
  );
}

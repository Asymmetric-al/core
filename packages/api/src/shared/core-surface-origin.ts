import { CORE_SUFFIXES, isCoreDevelopmentHost } from "@asym/auth/core-names";
import { canonicalUpstreamOrigin } from "@asym/env/front-origin";

type Surface = "admin" | "donor";
export type CoreSurfaceEnvironment = Readonly<
  Record<string, string | null | undefined>
>;

const surfaces = {
  admin: {
    labels: ["admin", "app", "development-admin"],
    ports: ["3030"],
    projectId: "prj_SB9DucsrJOT0wF1v43SWMFsSNdn8",
  },
  donor: {
    labels: ["donor", "give", "development-donor"],
    ports: ["3000", "3005"],
    projectId: "prj_dZG3XkklLVZyqm85FW5Vvv7ph3kL",
  },
};

export function coreSurfaceOrigin(
  surface: Surface,
  env: CoreSurfaceEnvironment = process.env,
): string | null {
  const configured =
    surface === "admin"
      ? env.NEXT_PUBLIC_APP_URL
      : env.NEXT_PUBLIC_DONOR_URL || env.DONOR_APP_URL;
  const origin = canonicalUpstreamOrigin(configured?.replace(/\/$/, ""));
  if (!origin) return null;
  const url = new URL(origin);
  const admission = surfaces[surface];
  if (isCoreDevelopmentHost(url.hostname.replace(/^\[|\]$/g, ""))) {
    return url.hostname !== "0.0.0.0" &&
      env.NODE_ENV !== "production" &&
      !env.VERCEL_ENV &&
      env.VERCEL !== "1" &&
      admission.ports.includes(url.port)
      ? origin
      : null;
  }
  if (url.protocol !== "https:" || url.port) return null;
  if (
    admission.labels.some((label) =>
      CORE_SUFFIXES.some((suffix) => url.hostname === label + "." + suffix),
    )
  ) {
    return origin;
  }
  const deploymentHosts = [
    env.VERCEL_URL,
    env.VERCEL_BRANCH_URL,
    env.VERCEL_PROJECT_PRODUCTION_URL,
  ];
  return env.VERCEL === "1" &&
    env.VERCEL_PROJECT_ID === admission.projectId &&
    url.hostname.endsWith(".vercel.app") &&
    deploymentHosts.includes(url.hostname)
    ? origin
    : null;
}

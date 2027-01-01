import { serverEnv } from "@asym/env";
import { resolveDeploymentEnvironment } from "@asym/env/target-env";
import type { DeploymentEnvironmentLabel } from "@asym/env/target-env";

export const isReceivingOn = (): boolean =>
  String(serverEnv.RESEND_RECEIVING_ENABLED) === "true";

export const receivingEnvironment = (): DeploymentEnvironmentLabel =>
  resolveDeploymentEnvironment({
    VERCEL_ENV: process.env.VERCEL_ENV,
    VERCEL_TARGET_ENV: process.env.VERCEL_TARGET_ENV,
  });

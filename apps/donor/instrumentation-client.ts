import "@asym/env/zod-jitless";
import {
  captureAndStripInviteFragment,
  clearPendingInviteFragment,
  errorTunnelAddress,
  getSentryCompatibilityOptions,
  scrubClientSecrets,
  scrubInviteFragmentFromUrl,
} from "@asym/lib/monitoring/sentry-policy";
import { hearTraversalsFirst } from "@asym/ui/lib/traversals";
import {
  browserSessionIntegration,
  captureRouterTransitionStart,
  init,
} from "@sentry/nextjs";

captureAndStripInviteFragment();

hearTraversalsFirst();

if (process.env.NEXT_PUBLIC_SENTRY_DSN) {
  init({
    ...getSentryCompatibilityOptions(),
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
    tunnel: errorTunnelAddress(),
    environment: process.env.NODE_ENV,
    integrations: [browserSessionIntegration({ lifecycle: "route" })],
    tracesSampleRate: process.env.NODE_ENV === "production" ? 0.1 : 1,
  });
}

export const onRouterTransitionStart: typeof captureRouterTransitionStart = (
  href,
  navigationType,
) => {
  clearPendingInviteFragment(href);

  captureRouterTransitionStart(
    scrubClientSecrets(scrubInviteFragmentFromUrl(href)),
    navigationType,
  );
};

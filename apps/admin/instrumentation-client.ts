import "@asym/env/zod-jitless";
import {
  captureAndStripInviteFragment,
  clearPendingInviteFragment,
  errorTunnelAddress,
  getInviteSafeReplayOptions,
  getSentryCompatibilityOptions,
  replayOffSignInScreens,
  scrubInviteFragmentFromUrl,
} from "@asym/lib/monitoring/sentry-policy";
import { hearTraversalsFirst } from "@asym/ui/lib/traversals";
import {
  addIntegration,
  browserSessionIntegration,
  captureRouterTransitionStart,
  init,
  replayIntegration,
} from "@sentry/nextjs";

import { listenForBack } from "@/components/studio/back-listener";

captureAndStripInviteFragment();

hearTraversalsFirst();

listenForBack();

const REPLAY_SESSION_RATE = process.env.NODE_ENV === "production" ? 0.1 : 1;

function startMonitoring(): (href: string) => void {
  if (!process.env.NEXT_PUBLIC_SENTRY_DSN) {
    return () => undefined;
  }

  init({
    ...getSentryCompatibilityOptions(),
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
    tunnel: errorTunnelAddress(),
    environment: process.env.NODE_ENV,
    integrations: [browserSessionIntegration({ lifecycle: "route" })],
    replaysOnErrorSampleRate: 1,
    replaysSessionSampleRate: REPLAY_SESSION_RATE,
    tracesSampleRate: process.env.NODE_ENV === "production" ? 0.1 : 1,
  });

  return replayOffSignInScreens(
    replayIntegration(getInviteSafeReplayOptions()),
    { install: addIntegration, sessionSampleRate: REPLAY_SESSION_RATE },
  );
}

const beforeNavigation = startMonitoring();

export const onRouterTransitionStart: typeof captureRouterTransitionStart = (
  href,
  navigationType,
) => {
  beforeNavigation(href);
  clearPendingInviteFragment(href);

  captureRouterTransitionStart(
    scrubInviteFragmentFromUrl(href),
    navigationType,
  );
};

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
import * as Sentry from "@sentry/nextjs";

captureAndStripInviteFragment();

const REPLAY_SESSION_RATE = process.env.NODE_ENV === "production" ? 0.1 : 1.0;

function startMonitoring(): (href: string) => void {
  if (!process.env.NEXT_PUBLIC_SENTRY_DSN) {
    return () => undefined;
  }

  Sentry.init({
    ...getSentryCompatibilityOptions(),
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
    tunnel: errorTunnelAddress(),
    environment: process.env.NODE_ENV,
    integrations: [Sentry.browserSessionIntegration({ lifecycle: "route" })],
    replaysOnErrorSampleRate: 1.0,
    replaysSessionSampleRate: REPLAY_SESSION_RATE,
    tracesSampleRate: process.env.NODE_ENV === "production" ? 0.1 : 1.0,
  });

  return replayOffSignInScreens(
    Sentry.replayIntegration(getInviteSafeReplayOptions()),
    { install: Sentry.addIntegration, sessionSampleRate: REPLAY_SESSION_RATE },
  );
}

const beforeNavigation = startMonitoring();

export const onRouterTransitionStart: typeof Sentry.captureRouterTransitionStart =
  (href, navigationType) => {
    beforeNavigation(href);
    clearPendingInviteFragment(href);

    return Sentry.captureRouterTransitionStart(
      scrubInviteFragmentFromUrl(href),
      navigationType,
    );
  };

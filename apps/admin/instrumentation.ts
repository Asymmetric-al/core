import * as Sentry from "@sentry/nextjs";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./sentry.server.config");

    if (process.env.NODE_ENV === "development") {
      await import("./instrumentation.node");
    }
  }

  if (process.env.NEXT_RUNTIME === "edge") {
    await import("./sentry.edge.config");
  }
}

export async function onRequestError(
  ...failure: Parameters<typeof Sentry.captureRequestError>
) {
  const [, { path }, { routePath }] = failure;

  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { reportDataToolsFailure } =
      await import("./features/data-tools/server-failure");

    if (reportDataToolsFailure({ path, routePath })) {
      return;
    }
  }

  Sentry.captureRequestError(...failure);
}

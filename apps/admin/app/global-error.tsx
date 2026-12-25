"use client";

import "./globals.css";

import { Button } from "@asym/ui/components/shadcn/button";
import * as Sentry from "@sentry/nextjs";
import { useEffect } from "react";

export default function GlobalError({
  error,
  retry,
}: {
  error: (Error & { digest?: string }) | null | undefined;
  retry: () => void;
}) {
  const digest = error instanceof Error && error.digest ? error.digest : null;

  useEffect(() => {
    Sentry.captureException(error);
    console.error(error);
  }, [error]);

  return (
    <html lang="en">
      <body className="m-0 bg-background font-sans text-foreground">
        <title>Mission Control error</title>
        <main className="flex min-h-dvh items-center justify-center p-6">
          <section className="w-full max-w-110 rounded-2xl border border-border bg-card p-8 text-center shadow-lg">
            <p className="mb-3 text-sm font-medium text-muted-foreground">
              Mission Control
            </p>
            <h1 className="text-3xl font-semibold">This page couldn’t load</h1>
            {digest ? (
              <p className="mt-5 text-xs text-muted-foreground">
                Reference: {digest}
              </p>
            ) : null}
            <Button type="button" onClick={retry} className="mt-6">
              Try again
            </Button>
          </section>
        </main>
      </body>
    </html>
  );
}

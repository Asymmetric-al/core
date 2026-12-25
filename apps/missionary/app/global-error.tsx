"use client";

import "./globals.css";

import { Button } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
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
        <title>Missionary dashboard error</title>
        <main className="flex min-h-dvh items-center justify-center p-6">
          <div className="w-full max-w-110 text-center">
            <Card>
              <CardHeader>
                <p className="text-sm font-medium text-muted-foreground">
                  Missionary Dashboard
                </p>
                <CardTitle>
                  <h1 className="text-2xl font-semibold tracking-tight">
                    This page couldn’t load
                  </h1>
                </CardTitle>
              </CardHeader>
              {digest ? (
                <CardContent>
                  <p className="break-all text-xs text-muted-foreground">
                    Reference: {digest}
                  </p>
                </CardContent>
              ) : null}
              <CardFooter className="justify-center">
                <Button type="button" onClick={retry}>
                  Try again
                </Button>
              </CardFooter>
            </Card>
          </div>
        </main>
      </body>
    </html>
  );
}

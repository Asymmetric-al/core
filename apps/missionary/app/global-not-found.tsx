import "./globals.css";

import { TenantRecoveryLink } from "@asym/auth/tenant-navigation";
import { buttonVariants } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Not Found | Missionary Dashboard",
  description: "The requested missionary dashboard page does not exist.",
};

export default function GlobalNotFound() {
  return (
    <html lang="en">
      <body className="m-0 bg-background font-sans text-foreground">
        <main className="flex min-h-dvh items-center justify-center p-6">
          <div className="w-full max-w-110 text-center">
            <Card>
              <CardHeader>
                <p className="text-sm font-medium text-muted-foreground">404</p>
                <CardTitle>
                  <h1 className="text-2xl font-semibold tracking-tight">
                    Page not found
                  </h1>
                </CardTitle>
                <CardDescription>
                  This page may have moved. Check the address or return home.
                </CardDescription>
              </CardHeader>
              <CardFooter className="justify-center">
                <TenantRecoveryLink
                  surface="missionary"
                  className={buttonVariants()}
                >
                  Return home
                </TenantRecoveryLink>
              </CardFooter>
            </Card>
          </div>
        </main>
      </body>
    </html>
  );
}

import "virtual:base-ui-styles";
import "./analytics-fonts.css";

import React, { useEffect, useState } from "react";

import { isString } from "../../../apps/admin/lib/value-guards";
import { DonorPortalBrand } from "../../../apps/donor/features/donor/components/donor-portal-brand";
import { DonorPortalHeader } from "../../../apps/donor/features/donor/components/donor-portal-header";
import {
  MissionaryLayoutShell,
  MissionaryWorkspaceChrome,
} from "../../../apps/missionary/app/_providers/missionary-layout-shell";
import { RouteSkeleton } from "../../../apps/missionary/app/_providers/route-skeleton";
import AnalyticsPage from "../../../apps/missionary/app/analytics/page-client";
import { createRoot } from "react-dom/client";
import { NavigationCommandPalette } from "../../../packages/ui/components/primitives/navigation-command-palette";
import { Button } from "../../../packages/ui/components/shadcn/button";
import { Input } from "../../../packages/ui/components/shadcn/input";
import { ThemeProvider } from "../../../packages/ui/lib/theme-provider";

function WorkspaceContracts() {
  const [destination, setDestination] = useState("");
  const [signOutCalls, setSignOutCalls] = useState(0);

  const missionary =
    new URLSearchParams(location.search).get("workspace") === "missionary";

  const shared =
    new URLSearchParams(location.search).get("workspace") === "shared";

  const analytics =
    missionary &&
    new URLSearchParams(location.search).get("surface") === "analytics";

  useEffect(() => {
    const navigate = (event: Event) => {
      if (event instanceof CustomEvent && isString(event.detail)) {
        setDestination(event.detail);
      }
    };

    const signOut = () => setSignOutCalls((count) => count + 1);
    document.addEventListener("fixture-workspace-navigation", navigate);
    document.addEventListener("fixture-workspace-signout-start", signOut);

    return () => {
      document.removeEventListener("fixture-workspace-navigation", navigate);
      document.removeEventListener("fixture-workspace-signout-start", signOut);
    };
  }, []);

  const content = (
    <div className="grid gap-4 p-4">
      <h1>{missionary ? "Missionary" : "Donor"} workspace contracts</h1>
      <label htmlFor="workspace-note">Workspace note</label>
      <Input id="workspace-note" />
      <Button
        onClick={() => {
          document.dispatchEvent(
            new Event("fixture-workspace-signout-complete"),
          );
        }}
      >
        Complete sign out
      </Button>
      <output aria-label="Navigation destination">{destination}</output>
      <output aria-label="Sign out requests">{signOutCalls}</output>
    </div>
  );

  if (shared) {
    return (
      <main className="min-h-svh bg-background text-foreground p-4">
        <NavigationCommandPalette
          title="Shared navigation"
          triggerLabel="Search shared pages"
          items={[{ label: "Settings", href: "/workspace/settings" }]}
          onNavigate={setDestination}
        />
        {content}
      </main>
    );
  }

  if (analytics && new URLSearchParams(location.search).has("loading")) {
    return <RouteSkeleton />;
  }

  const page = analytics ? <AnalyticsPage /> : content;

  return missionary ? (
    <MissionaryLayoutShell
      workspace={<MissionaryWorkspaceChrome>{page}</MissionaryWorkspaceChrome>}
    >
      {page}
    </MissionaryLayoutShell>
  ) : (
    <div className="bg-background text-foreground">
      <DonorPortalHeader brand={<DonorPortalBrand organization={null} />} />
      <main>{content}</main>
    </div>
  );
}

const workspace = <WorkspaceContracts />;

const analytics =
  new URLSearchParams(location.search).get("workspace") === "missionary" &&
  new URLSearchParams(location.search).get("surface") === "analytics";

const root = document.querySelector("#root");

if (!root) {
  throw new Error("Fixture root is missing");
}

createRoot(root).render(
  new URLSearchParams(location.search).get("workspace") === "shared" ? (
    workspace
  ) : (
    <ThemeProvider
      attribute="class"
      forcedTheme="light"
      defaultTheme="light"
      enableSystem={false}
    >
      {analytics ? (
        <div className="font-sans antialiased fixture-analytics-fonts">
          {workspace}
        </div>
      ) : (
        workspace
      )}
    </ThemeProvider>
  ),
);

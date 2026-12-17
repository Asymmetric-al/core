import { createClearedEveKillSwitchState } from "@asym/api/eve/governance/types";
import { ShortcutHelp } from "@asym/ui/components/primitives/shortcut-help";
import React from "react";
import { createRoot } from "react-dom/client";

import { EveGovernanceView } from "../../../apps/admin/app/(app)/settings/eve/page-client";
import { TileCard } from "../../../apps/admin/features/mission-control/components/tiles/tile-card";
import { TemplateGalleryView } from "../../../apps/admin/src/cms-ui/web-studio/flows/TemplateGalleryView";

import "virtual:base-ui-styles";

const surface = new URLSearchParams(location.search).get("surface");
const auditTarget = `https://example.test/${"a".repeat(200)}`;

const root = document.querySelector("#root");

if (!root) {
  throw new Error("Fixture root is missing");
}

function renderSurface() {
  if (surface === "studio") {
    return <TemplateGalleryView />;
  }

  if (surface === "audit") {
    return (
      <main className="p-4">
        <EveGovernanceView
          isError={false}
          isLoading={false}
          data={{
            system: {
              source: "persisted",
              releaseEnabled: false,
              emergencyOff: false,
              killSwitchState: createClearedEveKillSwitchState(),
              policyStatus: "not_configured",
              stateVersion: 1,
              updatedAt: "2026-07-17T00:00:00.000Z",
            },
            recentRuns: [],
            auditHistory: [
              {
                id: "fixture-event",
                actorId: "verified-admin",
                identityMode: "admin",
                initiatorType: "authenticated_admin",
                initiatorId: "verified-admin",
                policyId: "eve-governance-kernel",
                policyStatus: "not_configured",
                action: "governance.inspect",
                target: auditTarget,
                result: "succeeded",
                modelRole: "not_used",
                evidenceSummary: "Redacted evidence",
                changeSummary: "No changes",
                decisionSummary: "Authorized inspection",
                debugMetadata: {},
                redactionVersion: "eve-audit-v1",
                createdAt: "2026-07-17T00:00:00.000Z",
              },
            ],
          }}
        />
      </main>
    );
  }

  if (surface === "tile") {
    return (
      <main className="mx-auto max-w-md p-4">
        <TileCard
          tile={{
            id: "fixture",
            title: "Fixture workspace",
            route: "#workspace",
            icon: "Settings",
            purpose: "Exercise independent action targets",
            inside: "Workspace contents",
            quickActions: [
              { label: "First action", href: "#first" },
              { label: "Second action", href: "#second" },
            ],
            roles: ["admin"],
          }}
        />
      </main>
    );
  }

  return <ShortcutHelp />;
}

createRoot(root).render(renderSurface());

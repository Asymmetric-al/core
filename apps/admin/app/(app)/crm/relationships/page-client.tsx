"use client";

import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@asym/ui/components/shadcn/tabs";
import { parseAsStringLiteral, useQueryStates } from "nuqs";
import { runDetached } from "../../_lib/route-guards";
import Commitments from "./commitments";
import Graph, { relationshipAddress } from "./graph";

export default function CrmRelationshipsPageClient() {
  const [{ tab }, write] = useQueryStates(
    {
      ...relationshipAddress,
      tab: parseAsStringLiteral([
        "relationships",
        "commitments",
      ] as const).withDefault("relationships"),
    },
    { history: "push" },
  );

  return (
    <Tabs
      className="min-w-0 gap-4"
      value={tab}
      onValueChange={(value) =>
        runDetached(
          write(
            value === "commitments"
              ? {
                  tab: "commitments",
                  party: null,
                  q: null,
                  type: null,
                  state: null,
                  sort: null,
                  dir: null,
                  after: null,
                }
              : null,
          ),
        )
      }
    >
      <TabsList aria-label="CRM relationships" variant="line">
        <TabsTrigger value="relationships">Relationships</TabsTrigger>
        <TabsTrigger value="commitments">Commitments</TabsTrigger>
      </TabsList>
      <TabsContent value="relationships">
        {tab === "relationships" ? <Graph /> : null}
      </TabsContent>
      <TabsContent value="commitments">
        {tab === "commitments" ? <Commitments /> : null}
      </TabsContent>
    </Tabs>
  );
}

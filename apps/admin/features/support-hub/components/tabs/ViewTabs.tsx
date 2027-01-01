"use client";

import { Badge } from "@asym/ui/components/shadcn/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { Tabs, TabsList, TabsTrigger } from "@asym/ui/components/shadcn/tabs";

import { useSupportAgents } from "../../hooks/use-support-agents";
import { useSupportConversations } from "../../hooks/use-support-conversations";
import { useUnassignedConversations } from "../../hooks/use-unassigned-conversations";
import { useCurrentSupportAgentId } from "../../lib/current-agent";
import { useSupportNow } from "../../lib/now";
import { asksForOwnWork, selectConversations } from "../../lib/selectors";
import { INBOX_VIEW_LABELS } from "../../lib/status-labels";

import type { SupportConversationFilter } from "../../lib/selectors";
import type { SupportInboxView } from "../../types";

interface ViewTabsProps {
  value: SupportInboxView;
  onValueChange: (next: SupportInboxView) => void;
  /**
   * Filter applied OUTSIDE of `view` so the per-tab counts reflect every other
   * active facet (status / labels / assignee / search). Pass `null` to count
   * over the unfiltered conversation set.
   */
  baseFilter: Omit<SupportConversationFilter, "view"> | null;
}

interface TabDefinition {
  view: SupportInboxView;
  label: string;
}

const TABS: TabDefinition[] = [
  { view: "all", label: INBOX_VIEW_LABELS.all },
  { view: "mine", label: INBOX_VIEW_LABELS.mine },
  { view: "unassigned", label: INBOX_VIEW_LABELS.unassigned },
  { view: "past-due", label: INBOX_VIEW_LABELS["past-due"] },
  { view: "escalated", label: INBOX_VIEW_LABELS.escalated },
];

const NO_FILTER: Omit<SupportConversationFilter, "agentId" | "view"> = {
  status: "all",
  q: "",
  labelSlugs: [],
  assignee: "",
};

/**
 * Inbox view switcher on the shared Tabs, each view with its count under
 * the other active filters (`baseFilter`).
 */
export function ViewTabs({ value, onValueChange, baseFilter }: ViewTabsProps) {
  const currentAgentId = useCurrentSupportAgentId();
  const agents = useSupportAgents();
  const conversations = useSupportConversations();
  const unassigned = useUnassignedConversations(baseFilter ?? {});
  const nowIso = useSupportNow();

  const countOf = (view: SupportInboxView): number | null => {
    if (view === "unassigned") {
      return unassigned.counts?.total ?? null;
    }

    const filter = {
      ...(baseFilter ?? NO_FILTER),
      agentId: currentAgentId,
      now: baseFilter?.now ?? nowIso,
      view,
    };

    if (!conversations.isReady || (!agents.isReady && asksForOwnWork(filter))) {
      return null;
    }

    return selectConversations(
      conversations.data,
      filter,
      conversations.restOfMine,
    ).length;
  };

  // Phones choose the view from a select (every view and count fits);
  // wider screens keep the tab strip.
  const selectLabel = (tab: TabDefinition) => {
    const count = countOf(tab.view);

    return count === null ? tab.label : `${tab.label} (${count})`;
  };

  return (
    <>
      <div className="shrink-0 sm:hidden">
        <Select<SupportInboxView>
          items={TABS.map((tab) => ({
            value: tab.view,
            label: selectLabel(tab),
          }))}
          value={value}
          onValueChange={(next) => {
            if (next !== null) {
              onValueChange(next);
            }
          }}
        >
          <SelectTrigger aria-label="Inbox view">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {TABS.map((tab) => (
              <SelectItem key={tab.view} value={tab.view}>
                {selectLabel(tab)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="hidden min-w-0 sm:block">
        <Tabs
          className="min-w-0"
          value={value}
          onValueChange={(next) => {
            const view = TABS.find((tab) => tab.view === next)?.view;

            if (view !== undefined) {
              onValueChange(view);
            }
          }}
        >
          <div className="max-w-full overflow-x-auto p-1">
            <TabsList aria-label="Inbox views">
              {TABS.map((tab) => {
                const count = countOf(tab.view);
                const isActive = value === tab.view;

                return (
                  <TabsTrigger key={tab.view} value={tab.view}>
                    {tab.label}
                    {count === null ? null : (
                      <>
                        <Badge
                          variant={isActive ? "default" : "secondary"}
                          aria-hidden
                        >
                          {count}
                        </Badge>
                        <span className="sr-only">
                          , {count}{" "}
                          {count === 1 ? "conversation" : "conversations"}
                        </span>
                      </>
                    )}
                  </TabsTrigger>
                );
              })}
            </TabsList>
          </div>
        </Tabs>
      </div>
    </>
  );
}

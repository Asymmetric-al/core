"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@asym/ui/components/shadcn/input-group";
import { RotateCcw, Search, X } from "lucide-react";
import * as React from "react";

import { AssigneeFilter } from "./AssigneeFilter";
import { InboxFilter } from "./InboxFilter";
import { LabelFilter } from "./LabelFilter";
import { LayoutToggle } from "./LayoutToggle";
import { StatusFilter } from "./StatusFilter";
import type { InboxChoice } from "../../lib/inbox-choices";
import { useSupportInboxState } from "../../lib/route-state";

/**
 * Search + filters + layout toggle row. Every control is bound to the URL via
 * `useSupportInboxState`, so deep links and saved views hydrate the toolbar
 * for free.
 */
export function InboxToolbar({
  searchRef: searchRefProp,
  inboxes,
}: {
  searchRef?: React.RefObject<HTMLInputElement | null>;
  inboxes?: InboxChoice[] | undefined;
} = {}) {
  const { state, setState } = useSupportInboxState();
  const ownSearchRef = React.useRef<HTMLInputElement | null>(null);
  const searchRef = searchRefProp ?? ownSearchRef;

  // Local mirror so typing isn't gated on URL replace latency.
  const [searchDraft, setSearchDraft] = React.useState(state.q);
  const [draftQuery, setDraftQuery] = React.useState(state.q);
  // Queries this field sent that the URL has not reflected yet, oldest first.
  const [sentQueries, setSentQueries] = React.useState<readonly string[]>([]);

  if (draftQuery !== state.q) {
    setDraftQuery(state.q);
    const echoIndex = sentQueries.indexOf(state.q);

    if (echoIndex === -1) {
      // Back/forward, a saved view or another control changed the search.
      setSearchDraft(state.q);
      setSentQueries([]);
    } else {
      // A late echo of our own query must not overwrite newer typing.
      setSentQueries(sentQueries.slice(echoIndex + 1));
    }
  }

  React.useEffect(() => {
    let handle: number | undefined;

    if (searchDraft !== state.q) {
      handle = window.setTimeout(() => {
        setSentQueries((sent) => [...sent, searchDraft]);
        setState({ q: searchDraft });
      }, 200);
    }

    return () => window.clearTimeout(handle);
  }, [searchDraft, setState, state.q]);

  const hasActiveFilters = Boolean(
    searchDraft ||
    state.inboxId ||
    state.status !== "all" ||
    state.labelSlugs.length > 0 ||
    state.assignee,
  );

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex min-w-0 grow basis-full items-center gap-2 sm:basis-80 sm:max-w-md">
        <div className="min-w-0 flex-1">
          <InputGroup>
            <InputGroupAddon>
              <Search aria-hidden="true" />
            </InputGroupAddon>
            <InputGroupInput
              ref={searchRef}
              value={searchDraft}
              onChange={(event) => setSearchDraft(event.target.value)}
              placeholder="Name, email or subject…"
              aria-label="Search conversations"
            />
            {searchDraft.length > 0 ? (
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Clear search"
                  onClick={() => {
                    // The button goes with the text; the search box keeps focus.
                    searchRef.current?.focus();
                    setSearchDraft("");
                  }}
                >
                  <X aria-hidden="true" />
                </InputGroupButton>
              </InputGroupAddon>
            ) : null}
          </InputGroup>
        </div>
        <div
          className="shrink-0 max-sm:w-11 aria-hidden:invisible"
          aria-hidden={!hasActiveFilters || undefined}
        >
          <Button
            type="button"
            variant="ghost"
            size="sm"
            title="Reset filters"
            className="w-full"
            disabled={!hasActiveFilters}
            onClick={() => {
              searchRef.current?.focus();
              setSearchDraft("");
              setSentQueries((sent) => [...sent, ""]);
              setState({
                q: "",
                inboxId: "",
                status: "all",
                labelSlugs: [],
                assignee: "",
              });
            }}
          >
            <RotateCcw aria-hidden="true" className="sm:hidden" />
            <span className="sr-only sm:not-sr-only">Reset filters</span>
          </Button>
        </div>
      </div>

      <div className="contents sm:flex sm:flex-wrap sm:items-center sm:gap-2 lg:ml-auto">
        <InboxFilter
          inboxes={inboxes}
          value={state.inboxId}
          onValueChange={(next) => setState({ inboxId: next })}
        />
        <div className="min-w-0 grow basis-36 sm:flex-none">
          <StatusFilter
            value={state.status}
            onValueChange={(next) => setState({ status: next })}
          />
        </div>
        <LabelFilter
          value={state.labelSlugs}
          onValueChange={(next) => setState({ labelSlugs: next })}
        />
        <div className="min-w-0 grow basis-40 sm:flex-none">
          <AssigneeFilter
            value={state.assignee}
            onValueChange={(next) => setState({ assignee: next })}
          />
        </div>
      </div>
      <LayoutToggle
        value={state.layout}
        onValueChange={(next) => setState({ layout: next })}
      />
    </div>
  );
}

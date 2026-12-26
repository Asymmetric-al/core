"use client";

import { useDataGridPanelShowsCards } from "@asym/ui/components/data-grid-panel";
import { useEffect } from "react";

import { unavailableNamesNotice } from "./reference-labels";

export function GroupLayoutReporter({
  onChange,
}: {
  onChange: (cards: boolean) => void;
}) {
  const cards = useDataGridPanelShowsCards();

  useEffect(() => onChange(cards), [cards, onChange]);

  return null;
}

export function ReferenceNamesNotice({
  tableColumns,
  cardColumns,
  groupsShowCards,
}: {
  tableColumns: readonly string[];
  cardColumns: readonly string[];
  groupsShowCards: boolean;
}) {
  const panelShowsCards = useDataGridPanelShowsCards();
  const cards = panelShowsCards || groupsShowCards;

  return (
    <p
      role="status"
      className="w-full basis-full text-sm text-muted-foreground empty:sr-only"
    >
      {unavailableNamesNotice(cards ? cardColumns : tableColumns)}
    </p>
  );
}

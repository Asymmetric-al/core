"use client";

import { Map, MapControls } from "@asym/ui/components/primitives/map";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { useShortcut } from "@asym/ui/components/primitives/shortcut";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Button } from "@asym/ui/components/shadcn/button";
import { Card } from "@asym/ui/components/shadcn/card";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
  EmptyContent,
} from "@asym/ui/components/shadcn/empty";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@asym/ui/components/shadcn/tabs";
import { Crosshair, Layers, Plus, Table as TableIcon } from "lucide-react";
import React, { useCallback, useRef, useState } from "react";
import { toast } from "sonner";

import type { Location } from "@/features/mission-control/locations/hooks/use-locations";

import { LocationEditor } from "@/features/mission-control/locations/components/LocationEditor";
import { LocationMarkers } from "@/features/mission-control/locations/components/LocationMarkers";
import { LocationTable } from "@/features/mission-control/locations/components/LocationTable";
import {
  useLocations,
  useDeleteLocation,
} from "@/features/mission-control/locations/hooks/use-locations";
import {
  LOCATION_TYPE_LABELS as MARKER_LABELS,
  LOCATION_TYPE_OPTIONS,
  getLocationTypeTone,
} from "@/features/mission-control/locations/location-labels";

import { runDetached } from "../../_lib/route-guards";

/**
 * The marker key, under the map so it never covers a pin and shows on every
 * screen size.
 */
function LocationsMapLegend({ locations }: { locations: Location[] }) {
  const presentTypes = new Set(locations.map((location) => location.type));

  const types = LOCATION_TYPE_OPTIONS.flatMap((option) =>
    presentTypes.has(option.value) ? [option.value] : [],
  );

  if (types.length === 0) {
    return null;
  }

  return (
    <ul
      aria-label="Marker types"
      className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted-foreground"
    >
      {types.map((type) => (
        <li key={type} className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className={`size-3 rounded-full ${getLocationTypeTone(type)}`}
          />
          {MARKER_LABELS[type]}
        </li>
      ))}
    </ul>
  );
}

type MapClickEvent = {
  lngLat: {
    lng: number;
    lat: number;
  };
};

function roundCoordinate(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function wrapLongitude(longitude: number): number {
  return ((((longitude + 180) % 360) + 360) % 360) - 180;
}

function toCoordinates(
  point: MapClickEvent["lngLat"],
): Pick<Location, "lat" | "lng"> {
  return {
    lat: roundCoordinate(point.lat),
    lng: roundCoordinate(wrapLongitude(point.lng)),
  };
}

export function LocationsWorkspace({
  list,
  removal,
  Editor,
}: {
  list: Pick<
    ReturnType<typeof useLocations>,
    "data" | "isLoading" | "isError" | "refetch"
  >;
  removal: Pick<
    ReturnType<typeof useDeleteLocation>,
    "mutateAsync" | "isPending"
  >;
  Editor: typeof LocationEditor;
}) {
  const { data: locations, isLoading, isError, refetch } = list;
  const { mutateAsync: deleteLocation, isPending: isDeleting } = removal;

  const [selectedLocation, setSelectedLocation] =
    useState<Partial<Location> | null>(null);

  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [isAdding, setIsAdding] = useState(false);
  const [view, setView] = useState("map");
  const listTab = useRef<HTMLButtonElement>(null);
  const editTrigger = useRef<HTMLElement | null>(null);
  const hasExplicitEditTrigger = useRef(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

  // Escape cancels pin placement, as it closes other transient modes. An
  // open dialog or menu takes Escape first.
  useShortcut(isAdding ? "escape" : null, () => setIsAdding(false), {
    allowInInput: true,
    description: "Cancel pin placement",
  });

  const handleMapClick = (e: MapClickEvent) => {
    if (isAdding) {
      setSelectedLocation({
        ...toCoordinates(e.lngLat),
        type: "custom",
        status: "draft",
      });
      setIsEditorOpen(true);
      setIsAdding(false);
      toast.info("Pin placed. Add the location's details.");
    }
  };

  // The keyboard path: the editor opens with empty coordinate fields.
  const handleAdd = () => {
    setIsAdding(false);
    setSelectedLocation({ type: "custom", status: "draft" });
    setIsEditorOpen(true);
  };

  const handleEditTrigger = useCallback((element: HTMLElement | null) => {
    editTrigger.current = element;
    hasExplicitEditTrigger.current = true;
  }, []);

  const handleEdit = useCallback((location: Location) => {
    if (!hasExplicitEditTrigger.current) {
      editTrigger.current =
        document.activeElement instanceof HTMLElement &&
        document.activeElement !== document.body
          ? document.activeElement
          : null;
    }

    hasExplicitEditTrigger.current = false;
    setSelectedLocation(location);
    setIsEditorOpen(true);
  }, []);

  const returnToList = useCallback(
    () =>
      editTrigger.current?.isConnected ? editTrigger.current : listTab.current,
    [],
  );

  // Asks first, in an AlertDialog rendered below.
  const handleDelete = useCallback((id: string) => {
    setDeleteError(null);
    setPendingDeleteId(id);
  }, []);

  const confirmDelete = async () => {
    if (!pendingDeleteId || isDeleting) {
      return;
    }

    setDeleteError(null);

    try {
      await deleteLocation(pendingDeleteId);
      toast.success("Location deleted");

      if (selectedLocation?.id === pendingDeleteId) {
        setIsEditorOpen(false);
      }

      setPendingDeleteId(null);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Could not delete this location. Try again.";

      setDeleteError(message);
      toast.error(message);
    }
  };

  const pendingDelete = locations?.find(
    (location) => location.id === pendingDeleteId,
  );

  const editorKey = `${selectedLocation?.id ?? "new"}-${selectedLocation?.lat ?? ""}-${selectedLocation?.lng ?? ""}-${isEditorOpen ? "open" : "closed"}`;

  const actions = (
    <>
      <Button
        variant={isAdding ? "secondary" : "outline"}
        onClick={() => {
          if (!isAdding) {
            setView("map");
          }

          setIsAdding(!isAdding);
        }}
        disabled={isLoading || isError}
        aria-pressed={isAdding}
      >
        <Crosshair aria-hidden="true" />
        Place on map
      </Button>
      <Button onClick={handleAdd}>
        <Plus aria-hidden="true" />
        Add location
      </Button>
    </>
  );

  let mapOverlay: React.ReactNode = null;

  if (isLoading) {
    mapOverlay = (
      <div role="status" className="absolute inset-0 bg-background/80 p-4">
        <Skeleton className="h-full w-full" />
        <span className="sr-only">Loading locations…</span>
      </div>
    );
  } else if (isError) {
    mapOverlay = (
      <div className="absolute inset-x-4 top-4">
        <Alert variant="destructive">
          <AlertTitle>Locations could not load</AlertTitle>
          <AlertDescription>
            Check your connection and try again.
            <Button variant="outline" onClick={() => runDetached(refetch())}>
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      </div>
    );
  } else if (locations?.length === 0 && !isAdding) {
    mapOverlay = (
      <div className="absolute inset-0 flex items-center justify-center bg-background/80">
        <Empty>
          <EmptyHeader>
            <EmptyTitle>No locations yet</EmptyTitle>
            <EmptyDescription>
              Add the first place where your work happens.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={handleAdd}>Add location</Button>
          </EmptyContent>
        </Empty>
      </div>
    );
  }

  return (
    <PageShell
      title="Locations"
      description="Where missionaries serve and projects run."
      density="compact"
      actions={actions}
    >
      <Tabs
        value={view}
        onValueChange={(next: string) => {
          setView(next);

          if (next === "table") {
            setIsAdding(false);
          }
        }}
        className="space-y-5"
      >
        <div className="flex justify-start">
          <TabsList aria-label="Locations view">
            <TabsTrigger value="map">
              <Layers aria-hidden="true" /> Map
            </TabsTrigger>
            <TabsTrigger ref={listTab} value="table">
              <TableIcon aria-hidden="true" /> List
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="map" className="m-0 flex flex-col gap-3">
          <div className="aspect-square max-h-locations-map w-full">
            <Card className="h-full w-full overflow-hidden py-0">
              <div className="relative h-full">
                <Map fitContainer zoom={1.5} onClick={handleMapClick}>
                  <MapControls />
                  {locations && locations.length > 0 ? (
                    <LocationMarkers
                      locations={locations}
                      onEdit={handleEdit}
                    />
                  ) : null}
                </Map>

                {mapOverlay}
                {isAdding && !isLoading && !isError && (
                  <div className="pointer-events-none absolute inset-x-4 top-4 z-20 flex justify-center">
                    <p
                      role="status"
                      className="rounded-xl border bg-background px-4 py-3 text-center text-sm font-medium shadow-sm"
                    >
                      Click the map to place a pin. Press Escape to cancel.
                    </p>
                  </div>
                )}
              </div>
            </Card>
          </div>
          {!isLoading && !isError ? (
            <LocationsMapLegend locations={locations ?? []} />
          ) : null}
        </TabsContent>

        <TabsContent value="table" className="m-0">
          <LocationTable
            data={locations ?? []}
            isLoading={isLoading}
            error={
              isError
                ? {
                    title: "Locations could not load",
                    message: "Check your connection and try again.",
                    retryLabel: "Try again",
                    onRetry: () => runDetached(refetch()),
                  }
                : null
            }
            onAdd={handleAdd}
            onEdit={handleEdit}
            onEditTrigger={handleEditTrigger}
            onDelete={handleDelete}
          />
        </TabsContent>
      </Tabs>

      <Editor
        key={editorKey}
        location={selectedLocation}
        finalFocus={
          view === "table" && selectedLocation?.id ? returnToList : undefined
        }
        isOpen={isEditorOpen}
        onOpenChange={(open) => {
          if (pendingDeleteId === null) {
            setIsEditorOpen(open);
          }
        }}
        onDelete={handleDelete}
      />
      <AlertDialog
        open={pendingDeleteId !== null}
        onOpenChange={(open) => {
          if (!open && !isDeleting) {
            setPendingDeleteId(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete {pendingDelete?.title ?? "this location"}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This can’t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError ? (
            <Alert variant="destructive">
              <AlertDescription>{deleteError}</AlertDescription>
            </Alert>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>Cancel</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={isDeleting}
              onClick={() => runDetached(confirmDelete())}
            >
              {isDeleting ? "Deleting…" : "Delete location"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </PageShell>
  );
}

export default function LocationsPage() {
  const list = useLocations();
  const removal = useDeleteLocation();

  return (
    <LocationsWorkspace list={list} removal={removal} Editor={LocationEditor} />
  );
}

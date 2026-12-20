"use client";

import {
  MapMarker,
  MarkerContent,
  useMap,
} from "@asym/ui/components/primitives/map";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import { cn } from "@asym/ui/lib/utils";
import { MapPin } from "lucide-react";
import { useLayoutEffect, useState } from "react";

import type { Location } from "../hooks/use-locations";
import { getLocationTypeLabel, getLocationTypeTone } from "../location-labels";
import { groupPins, locationBounds } from "../location-map";

export function LocationMarkers({
  locations,
  onEdit,
}: {
  locations: Location[];
  onEdit: (location: Location) => void;
}) {
  const { map } = useMap();
  const [groups, setGroups] = useState<Location[][]>([]);
  const [picker, setPicker] = useState<string | null>(null);
  const choices = groups.find((group) => group[0]?.id === picker);

  useLayoutEffect(() => {
    const bounds = locationBounds(locations);

    if (!map || !bounds) {
      return () => undefined;
    }

    const update = () => {
      setGroups(
        groupPins(locations, map.getCenter().lng, (point) =>
          map.project(point),
        ),
      );
    };

    let fitting = false;
    let overview = true;

    const onNavigate = () => {
      if (!fitting) {
        overview = false;
      }
    };

    const fit = () => {
      if (!overview) {
        return;
      }

      const narrow = map.getContainer().clientWidth < 576;
      fitting = true;

      if (bounds[0] === bounds[2] && bounds[1] === bounds[3]) {
        map.jumpTo({ center: [bounds[0], bounds[1]], zoom: 8 });
      } else {
        map.fitBounds(bounds, {
          padding: {
            left: 32,
            top: 32,
            right: narrow ? 32 : 92,
            bottom: narrow ? 92 : 32,
          },
          duration: 0,
          maxZoom: 8,
        });
      }

      fitting = false;
    };

    fit();
    update();
    map.on("resize", fit);
    map.on("moveend", update);
    map.on("zoomstart", onNavigate);
    map.on("dragstart", onNavigate);

    return () => {
      map.off("resize", fit);
      map.off("moveend", update);
      map.off("zoomstart", onNavigate);
      map.off("dragstart", onNavigate);
    };
  }, [locations, map]);

  return (
    <>
      {groups.map((group) => {
        const first = group[0];

        if (!first) {
          return null;
        }

        const multiple = group.length > 1;

        return (
          <MapMarker
            key={first.id}
            longitude={first.lng}
            latitude={first.lat}
            label={
              multiple
                ? `Choose from ${group.length} locations`
                : `Edit ${first.title}`
            }
            onClick={() => (multiple ? setPicker(first.id) : onEdit(first))}
          >
            <MarkerContent>
              <div className="grid size-11 place-items-center">
                <div
                  className={cn(
                    "grid place-items-center rounded-full border-background shadow-lg",
                    multiple
                      ? "size-8 border-2 bg-primary text-xs font-semibold text-primary-foreground"
                      : `size-6 border-4 ${getLocationTypeTone(first.type)}`,
                  )}
                >
                  {multiple ? (
                    group.length
                  ) : (
                    <MapPin
                      aria-hidden="true"
                      className="size-3 text-primary-foreground"
                    />
                  )}
                </div>
              </div>
            </MarkerContent>
          </MapMarker>
        );
      })}
      <Dialog
        open={Boolean(choices)}
        onOpenChange={(open) => {
          if (!open) {
            setPicker(null);
          }
        }}
      >
        <DialogContent scrollable>
          <DialogHeader>
            <DialogTitle>Choose a location</DialogTitle>
            <DialogDescription>
              These locations share a pin at this zoom level.
            </DialogDescription>
          </DialogHeader>
          <ul className="flex flex-col gap-2">
            {choices?.map((place) => (
              <li key={place.id}>
                <Button
                  variant="outline"
                  size="multiline"
                  className="w-full"
                  onClick={() => {
                    setPicker(null);
                    onEdit(place);
                  }}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-3 shrink-0 rounded-full",
                      getLocationTypeTone(place.type),
                    )}
                  />
                  <span className="min-w-0 w-full text-left wrap-anywhere">
                    {place.title}
                    <span className="block text-xs font-normal text-muted-foreground">
                      {getLocationTypeLabel(place.type)}
                    </span>
                  </span>
                </Button>
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    </>
  );
}

"use client";

// maplibre-gl 6 ships ESM only and no default export.
import { withAppBasePath } from "@asym/database/document-reload";
import { AlertCircle } from "lucide-react";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useTheme } from "next-themes";
import {
  createContext,
  use,
  useLayoutEffect,
  useEffect,
  useMemo,
  useRef,
  useReducer,
  useCallback,
} from "react";
import type { ReactNode, RefObject } from "react";
import { createPortal } from "react-dom";

import { cn } from "@asym/ui/lib/utils";

import { runDetached } from "../../lib/detached";

const mapOverlayPositions = {
  "top-left": "top-4 left-4",
  "top-right": "top-4 right-4",
  "bottom-left": "bottom-4 left-4",
  "bottom-right": "bottom-4 right-4",
  center: "top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2",
};

type MapContextValue = {
  map: maplibregl.Map | null;
  isLoaded: boolean;
  initializationFailed: boolean;
};

const MapContext = createContext<MapContextValue | null>(null);

export function useMap() {
  const context = use(MapContext);

  if (!context) {
    throw new Error("useMap must be used within a Map component");
  }

  return context;
}

const STYLES = {
  dark: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
  light: "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json",
};

const MAPLIBRE_PUBLIC_WORKER_URL = "/maplibre/maplibre-gl-worker.mjs";

export function resolveMaplibreWorkerUrl() {
  return withAppBasePath(MAPLIBRE_PUBLIC_WORKER_URL);
}

function ensureMaplibreWorkerUrl() {
  if (typeof window === "undefined") {
    return;
  }

  if (maplibregl.getWorkerUrl()) {
    return;
  }

  maplibregl.setWorkerUrl(resolveMaplibreWorkerUrl());
}

type InitialViewState = {
  longitude: number;
  latitude: number;
  zoom: number;
};

type MapProps = {
  children?: ReactNode;
  styles?: {
    light?: string;
    dark?: string;
  };
  center?: [number, number];
  zoom?: number;
  initialViewState?: InitialViewState;
  fitContainer?: boolean;
  className?: string;
  onLoad?: (map: maplibregl.Map) => void;
  onClick?: (e: maplibregl.MapMouseEvent) => void;
};

function Loader() {
  return (
    <div className="bg-background/80 absolute inset-0 z-50 flex flex-col items-center justify-center backdrop-blur-md">
      <div className="relative flex items-center justify-center mb-4">
        <div className="absolute inset-0 rounded-full bg-primary/10 animate-ping" />
        <div className="relative size-12 rounded-full border-4 border-primary/20 border-t-primary animate-spin" />
      </div>
      <div className="flex gap-1.5 items-center">
        <span className="text-muted-foreground text-sm font-medium">
          Loading Map
        </span>
        <div className="flex gap-1">
          <span className="size-1 rounded-full bg-primary" />
          <span className="size-1 rounded-full bg-primary animate-bounce [animation-delay:150ms]" />
          <span className="size-1 rounded-full bg-primary animate-bounce [animation-delay:300ms]" />
        </div>
      </div>
    </div>
  );
}

function InitializationFailed() {
  return (
    <div
      role="alert"
      className="bg-background/80 absolute inset-0 z-50 flex flex-col items-center justify-center px-6 backdrop-blur-md"
    >
      <div className="bg-destructive/10 mb-4 flex size-12 items-center justify-center rounded-full">
        <AlertCircle className="size-6 text-destructive" aria-hidden="true" />
      </div>
      <p className="text-foreground text-sm font-medium">
        Unable to initialize the map
      </p>
      <p className="text-muted-foreground mt-1 max-w-xs text-center text-sm">
        This browser cannot start the map. WebGL2 support is required.
      </p>
    </div>
  );
}

function isGpuInitializationError(error: unknown): error is Error {
  return (
    error instanceof maplibregl.GPUInitializationError ||
    (error instanceof Error && error.name === "GPUInitializationError")
  );
}

type MapEvent =
  | { type: "ready"; map: maplibregl.Map }
  | { type: "reset" | "failed" };

function mapLifecycle(
  previous: MapContextValue,
  event: MapEvent,
): MapContextValue {
  if (event.type === "ready") {
    if (
      previous.isLoaded &&
      previous.map === event.map &&
      !previous.initializationFailed
    ) {
      return previous;
    }

    return { map: event.map, isLoaded: true, initializationFailed: false };
  }

  return {
    map: null,
    isLoaded: false,
    initializationFailed: event.type === "failed",
  };
}

export function Map({
  children,
  styles,
  center,
  zoom,
  initialViewState,
  fitContainer = false,
  className,
  onLoad,
  onClick,
}: MapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<maplibregl.Map | null>(null);
  const hasInitializedRef = useRef(false);
  const onLoadRef = useRef(onLoad);
  const onClickRef = useRef(onClick);

  const [mapState, dispatchMap] = useReducer(mapLifecycle, {
    map: null,
    isLoaded: false,
    initializationFailed: false,
  });

  const { resolvedTheme } = useTheme();

  const lightStyle = styles?.light ?? STYLES.light;
  const darkStyle = styles?.dark ?? STYLES.dark;
  const mapLoaded = mapState.isLoaded && mapState.map !== null;

  useEffect(() => {
    onLoadRef.current = onLoad;
  }, [onLoad]);

  useEffect(() => {
    onClickRef.current = onClick;
  }, [onClick]);

  useEffect((): (() => void) | undefined => {
    if (hasInitializedRef.current || !containerRef.current) {
      return undefined;
    }

    const currentTheme = resolvedTheme === "dark" ? "dark" : "light";
    const initialStyle = currentTheme === "dark" ? darkStyle : lightStyle;

    const initialCenter: [number, number] = initialViewState
      ? [initialViewState.longitude, initialViewState.latitude]
      : (center ?? [0, 20]);

    const initialZoom = initialViewState?.zoom ?? zoom ?? 2;

    try {
      ensureMaplibreWorkerUrl();

      const map = new maplibregl.Map({
        container: containerRef.current,
        style: initialStyle,
        center: initialCenter,
        zoom: initialZoom,
        attributionControl: false,
      });

      mapInstanceRef.current = map;
      hasInitializedRef.current = true;

      const onMapLoad = () => {
        if (!mapInstanceRef.current) {
          return;
        }

        dispatchMap({ type: "ready", map: mapInstanceRef.current });
        onLoadRef.current?.(map);
      };

      const onMapError = (e: maplibregl.ErrorEvent) => {
        console.error("MapLibre error:", e);

        if (mapInstanceRef.current) {
          dispatchMap({ type: "ready", map: mapInstanceRef.current });
        }
      };

      const onMapClick = (e: maplibregl.MapMouseEvent) => {
        onClickRef.current?.(e);
      };

      if (map.loaded()) {
        onMapLoad();
      } else {
        map.on("load", onMapLoad);
      }

      map.on("error", onMapError);
      map.on("click", onMapClick);

      return () => {
        map.off("load", onMapLoad);
        map.off("error", onMapError);
        map.off("click", onMapClick);
        map.remove();
        mapInstanceRef.current = null;
        hasInitializedRef.current = false;
        dispatchMap({ type: "reset" });
      };
    } catch (error) {
      hasInitializedRef.current = true;
      console.error(
        isGpuInitializationError(error)
          ? "MapLibre GPUInitializationError: WebGL2 is unavailable."
          : "Failed to initialize map:",
        error,
      );
      mapInstanceRef.current = null;
      dispatchMap({ type: "failed" });

      return undefined;
    }
  }, [center, darkStyle, initialViewState, lightStyle, resolvedTheme, zoom]);

  useEffect(() => {
    const map = mapInstanceRef.current;

    if (!map || !mapLoaded) {
      return;
    }

    const currentTheme = resolvedTheme === "dark" ? "dark" : "light";
    const targetStyle = currentTheme === "dark" ? darkStyle : lightStyle;

    const currentStyleName = map.getStyle()?.name?.toLowerCase() ?? "";
    const isCurrentlyDark = currentStyleName.includes("dark");
    const shouldBeDark = currentTheme === "dark";

    if (isCurrentlyDark !== shouldBeDark) {
      map.setStyle(targetStyle);
    }
  }, [resolvedTheme, darkStyle, lightStyle, mapLoaded]);

  useEffect(() => {
    const map = mapInstanceRef.current;

    if (!map || !mapLoaded) {
      return;
    }

    if (center && zoom !== undefined) {
      map.flyTo({ center, zoom, duration: 1500 });
    }
  }, [center, zoom, mapLoaded]);

  let mapStatus: ReactNode = null;

  if (mapState.initializationFailed) {
    mapStatus = <InitializationFailed />;
  } else if (!mapLoaded) {
    mapStatus = <Loader />;
  }

  return (
    <MapContext.Provider value={mapState}>
      <div
        ref={containerRef}
        className={cn(
          "bg-muted relative h-full w-full @container/map",
          fitContainer ? "min-h-0" : "min-h-100",
          className,
        )}
      >
        {mapStatus}
        {mapLoaded && children}
      </div>
    </MapContext.Provider>
  );
}

type MarkerContextValue = {
  markerRef: RefObject<maplibregl.Marker | null>;
  element: HTMLDivElement | null;
};

const MarkerContext = createContext<MarkerContextValue | null>(null);

function useMarkerContext() {
  const ctx = use(MarkerContext);

  if (!ctx) {
    throw new Error("Must be used within MapMarker");
  }

  return ctx;
}

type MapMarkerProps = {
  longitude: number;
  latitude: number;
  children: ReactNode;
  onClick?: () => void;
  draggable?: boolean;
  /**
   * Accessible name for a clickable marker. With `onClick`, the marker becomes
   * a focusable button that Enter and Space activate.
   */
  label?: string;
};

export function MapMarker({
  longitude,
  latitude,
  children,
  onClick,
  draggable = false,
  label,
}: MapMarkerProps) {
  const { map, isLoaded } = useMap();
  const markerRef = useRef<maplibregl.Marker | null>(null);
  const initialLngLatRef = useRef<[number, number]>([longitude, latitude]);
  const onClickRef = useRef(onClick);

  const markerElement = useMemo<HTMLDivElement | null>(() => {
    if (typeof document === "undefined") {
      return null;
    }

    const element = document.createElement("div");
    // The focus ring only shows for keyboard-activatable markers (below).
    element.className =
      "map-marker-container rounded-full outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

    return element;
  }, []);

  useEffect(() => {
    onClickRef.current = onClick;

    if (markerElement) {
      markerElement.style.setProperty("cursor", onClick ? "pointer" : "");
    }
  }, [markerElement, onClick]);

  // Keyboard reach: a labelled, clickable marker is a button in the tab order.
  const keyboardLabel = onClick ? label : undefined;
  useEffect((): (() => void) | undefined => {
    if (!markerElement) {
      return undefined;
    }

    if (!keyboardLabel) {
      markerElement.removeAttribute("role");
      markerElement.removeAttribute("tabindex");
      markerElement.removeAttribute("aria-label");

      return undefined;
    }

    markerElement.setAttribute("role", "button");
    markerElement.setAttribute("tabindex", "0");
    markerElement.setAttribute("aria-label", keyboardLabel);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Enter" && event.key !== " ") {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      onClickRef.current?.();
    };

    markerElement.addEventListener("keydown", handleKeyDown);

    return () => markerElement.removeEventListener("keydown", handleKeyDown);
  }, [keyboardLabel, markerElement]);

  useLayoutEffect((): (() => void) | undefined => {
    if (!isLoaded || !map || !markerElement) {
      return undefined;
    }

    const handleMarkerClick = (event: MouseEvent) => {
      event.stopPropagation();
      onClickRef.current?.();
    };

    markerElement.addEventListener("click", handleMarkerClick);

    const marker = new maplibregl.Marker({
      element: markerElement,
      draggable,
    })
      .setLngLat(initialLngLatRef.current)
      .addTo(map);

    markerRef.current = marker;

    return () => {
      markerElement.removeEventListener("click", handleMarkerClick);
      marker.remove();

      if (markerRef.current === marker) {
        markerRef.current = null;
      }
    };
  }, [draggable, isLoaded, map, markerElement]);

  useEffect(() => {
    const marker = markerRef.current;

    if (!marker) {
      return;
    }

    marker.setLngLat([longitude, latitude]);
  }, [longitude, latitude]);

  const markerContext = useMemo<MarkerContextValue>(
    () => ({
      markerRef,
      element: markerElement,
    }),
    [markerElement],
  );

  return (
    <MarkerContext.Provider value={markerContext}>
      {children}
    </MarkerContext.Provider>
  );
}

export function MarkerContent({
  children,
  className,
}: {
  children?: ReactNode;
  className?: string;
}) {
  const { element } = useMarkerContext();

  if (!element) {
    return null;
  }

  return createPortal(
    <div
      className={cn(
        "relative transition-transform duration-200 [@media(hover:hover)_and_(pointer:fine)]:hover:scale-110",
        className,
      )}
    >
      {children ?? (
        <div className="size-6 rounded-full border-4 border-white bg-primary shadow-xl ring-2 ring-primary/20" />
      )}
    </div>,
    element,
  );
}

export function MarkerPopup({
  children,
  className,
  offset = 20,
}: {
  children: ReactNode;
  className?: string;
  offset?: number;
}) {
  const { markerRef } = useMarkerContext();

  const container = useMemo<HTMLDivElement | null>(() => {
    if (typeof document === "undefined") {
      return null;
    }

    return document.createElement("div");
  }, []);

  useEffect((): (() => void) | undefined => {
    const marker = markerRef.current;

    if (!marker || !container) {
      return undefined;
    }

    const popup = new maplibregl.Popup({
      offset,
      closeButton: false,
      className: "custom-maplibre-popup",
    })
      .setMaxWidth("none")
      .setDOMContent(container);

    marker.setPopup(popup);

    return () => {
      popup.remove();
    };
  }, [container, markerRef, offset]);

  if (!container) {
    return null;
  }

  return createPortal(
    <div
      className={cn(
        "bg-popover text-popover-foreground border-border/50 relative rounded-2xl border p-0 shadow-2xl",
        className,
      )}
    >
      {children}
    </div>,
    container,
  );
}

export function MapOverlay({
  children,
  className,
  position = "top-left",
}: {
  children: ReactNode;
  className?: string;
  position?:
    | "top-left"
    | "top-right"
    | "bottom-left"
    | "bottom-right"
    | "center";
}) {
  return (
    <div
      className={cn("absolute z-10", mapOverlayPositions[position], className)}
    >
      {children}
    </div>
  );
}

function ZoomInIcon() {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="text-muted-foreground"
    >
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

function ZoomOutIcon() {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="text-muted-foreground"
    >
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

function LocateIcon() {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="text-muted-foreground"
    >
      <line x1="2" y1="12" x2="5" y2="12" />
      <line x1="19" y1="12" x2="22" y2="12" />
      <line x1="12" y1="2" x2="12" y2="5" />
      <line x1="12" y1="19" x2="12" y2="22" />
      <circle cx="12" cy="12" r="7" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function MaximizeIcon() {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="text-muted-foreground"
    >
      <path d="M8 3H5a2 2 0 0 0-2 2v3" />
      <path d="M21 8V5a2 2 0 0 0-2-2h-3" />
      <path d="M3 16v3a2 2 0 0 0 2 2h3" />
      <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
    </svg>
  );
}

function SunIcon() {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="text-muted-foreground"
    >
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2" />
      <path d="M12 20v2" />
      <path d="m4.93 4.93 1.41 1.41" />
      <path d="m17.66 17.66 1.41 1.41" />
      <path d="M2 12h2" />
      <path d="M20 12h2" />
      <path d="m6.34 17.66-1.41 1.41" />
      <path d="m19.07 4.93-1.41 1.41" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="text-muted-foreground"
    >
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </svg>
  );
}

export function MapControls({
  position = "bottom-right",
  showZoom = true,
  showGeolocate = true,
  showFullscreen = true,
  className,
}: {
  position?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
  showZoom?: boolean;
  showGeolocate?: boolean;
  showFullscreen?: boolean;
  className?: string;
}) {
  const { map, isLoaded } = useMap();

  const handleZoomIn = useCallback(() => {
    map?.zoomIn();
  }, [map]);

  const handleZoomOut = useCallback(() => {
    map?.zoomOut();
  }, [map]);

  const handleGeolocate = useCallback(() => {
    const geolocation: Geolocation | undefined = navigator.geolocation;

    if (geolocation === undefined || !map) {
      return;
    }

    geolocation.getCurrentPosition((pos) => {
      map.flyTo({
        center: [pos.coords.longitude, pos.coords.latitude],
        zoom: 14,
      });
    });
  }, [map]);

  const handleFullscreen = useCallback(() => {
    const el = map?.getContainer();

    if (!el) {
      return;
    }

    if (document.fullscreenElement) {
      runDetached(document.exitFullscreen());

      return;
    }

    runDetached(el.requestFullscreen());
  }, [map]);

  if (!isLoaded || !map) {
    return null;
  }

  return (
    <MapOverlay
      position={position}
      className={cn("flex flex-col gap-2", className)}
    >
      <div className="bg-popover/90 border-border/80 ring-border/40 flex flex-col divide-y divide-border/60 overflow-hidden rounded-2xl border shadow-lg ring-1 backdrop-blur-xl *:grid *:min-h-11 *:min-w-11 *:place-items-center @max-xl/map:flex-row @max-xl/map:divide-x @max-xl/map:divide-y-0">
        {showZoom && (
          <>
            <button
              type="button"
              onClick={handleZoomIn}
              className="hover:bg-accent p-2.5 transition-colors"
              aria-label="Zoom in"
              title="Zoom in"
            >
              <ZoomInIcon />
            </button>
            <button
              type="button"
              onClick={handleZoomOut}
              className="hover:bg-accent p-2.5 transition-colors"
              aria-label="Zoom out"
              title="Zoom out"
            >
              <ZoomOutIcon />
            </button>
          </>
        )}
        {showGeolocate && (
          <button
            type="button"
            onClick={handleGeolocate}
            className="hover:bg-accent p-2.5 transition-colors"
            aria-label="Find my location"
            title="Find my location"
          >
            <LocateIcon />
          </button>
        )}
        {showFullscreen && (
          <button
            type="button"
            onClick={handleFullscreen}
            className="hover:bg-accent p-2.5 transition-colors"
            aria-label="Toggle full screen"
            title="Toggle full screen"
          >
            <MaximizeIcon />
          </button>
        )}
      </div>
    </MapOverlay>
  );
}

export function MapStyleToggle({
  position = "bottom-right",
  className,
}: {
  position?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
  className?: string;
}) {
  const { resolvedTheme, setTheme } = useTheme();
  const { map, isLoaded } = useMap();

  if (!isLoaded || !map) {
    return null;
  }

  return (
    <MapOverlay position={position} className={cn(className)}>
      <button
        type="button"
        onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
        aria-label="Toggle map theme"
        className="bg-popover/90 border-border/80 ring-border/40 hover:bg-accent press-feedback flex size-10 items-center justify-center rounded-2xl border shadow-lg ring-1 backdrop-blur-xl"
      >
        {resolvedTheme === "dark" ? <SunIcon /> : <MoonIcon />}
      </button>
    </MapOverlay>
  );
}

export function MapLegend({
  children,
  className,
  title = "Legend",
  position = "bottom-left",
}: {
  children: ReactNode;
  className?: string;
  title?: string;
  position?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
}) {
  const { map, isLoaded } = useMap();

  if (!isLoaded || !map) {
    return null;
  }

  return (
    <MapOverlay
      position={position}
      className={cn("hidden lg:block", className)}
    >
      <div className="bg-popover/90 border-border/80 ring-border/40 min-w-40 rounded-2xl border p-4 shadow-sm ring-1 backdrop-blur-xl">
        <p className="text-muted-foreground mb-3 text-xs font-bold uppercase tracking-wider">
          {title}
        </p>
        <div className="space-y-2.5">{children}</div>
      </div>
    </MapOverlay>
  );
}

// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import { LocationsWorkspace } from "../../../../../../apps/admin/app/(app)/mobilize/locations/page-client";
import { LocationForm } from "../../../../../../apps/admin/features/mission-control/locations/components/LocationEditor";
import type { LocationEditorProps } from "../../../../../../apps/admin/features/mission-control/locations/components/LocationEditor";
import type { Location } from "../../../../../../apps/admin/features/mission-control/locations/hooks/use-locations";

const upsert =
  vi.fn<React.ComponentProps<typeof LocationForm>["upsertLocation"]>();

const { mapPoint, queryState, refetch, remove } = vi.hoisted(() => ({
  mapPoint: { lng: 12.5, lat: 41.9 },
  queryState: { isLoading: false, isError: false, empty: false },
  refetch: vi.fn(),
  remove: vi.fn(),
}));

const commonLocation = {
  tenant_id: "tenant",
  created_at: null,
  image_public_id: null,
  sort_key: null,
};

const LOCATIONS = [
  {
    ...commonLocation,
    id: "loc-1",
    title: "Amazon Medical Center",
    summary: "",
    type: "project",
    linked_id: null,
    status: "published",
    lat: -3.1,
    lng: -60.02,
    updated_at: "2026-10-01T12:00:00.000Z",
  },
  {
    ...commonLocation,
    id: "loc-2",
    title: "Nairobi team house",
    summary: "",
    type: "missionary",
    linked_id: null,
    status: "draft",
    lat: -1.29,
    lng: 36.82,
    updated_at: "2026-09-15T12:00:00.000Z",
  },
] satisfies Location[];

function LocationEditor(props: LocationEditorProps) {
  return (
    <LocationForm
      {...props}
      linkedEntities={{ missionaries: [], projects: [] }}
      upsertLocation={upsert}
      isSaving={false}
    />
  );
}

function LocationsPage({ locations = LOCATIONS }: { locations?: Location[] }) {
  return (
    <LocationsWorkspace
      list={{
        data: queryState.empty ? [] : locations,
        isLoading: queryState.isLoading,
        isError: queryState.isError,
        refetch,
      }}
      removal={{ mutateAsync: remove, isPending: false }}
      Editor={LocationEditor}
    />
  );
}

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: jsdom has no WebGL2 renderer or worker canvas. Deliver map clicks and mount marker elements through the real Core map.
vi.mock("maplibre-gl", () => {
  class MapSurface {
    readonly container: HTMLElement;
    readonly control = document.createElement("button");
    readonly clicks = new Set<(event: { lngLat: typeof mapPoint }) => void>();

    constructor({ container }: { container: HTMLElement }) {
      this.container = container;
      this.control.type = "button";
      this.control.textContent = "Simulated map click";
      this.control.addEventListener("click", () => {
        for (const click of this.clicks) {
          click({ lngLat: mapPoint });
        }
      });

      container.append(this.control);
    }

    loaded() {
      return true;
    }
    getStyle() {
      return { name: "light" };
    }
    getCenter() {
      return { lng: 0 };
    }
    project([lng, lat]: [number, number]) {
      return { x: lng * 4, y: lat * 4 };
    }
    getContainer() {
      return this.container;
    }
    fitBounds = vi.fn();
    flyTo = vi.fn();
    on(type: string, handler: (event: { lngLat: typeof mapPoint }) => void) {
      if (type === "click") {
        this.clicks.add(handler);
      }
    }

    off(type: string, handler: (event: { lngLat: typeof mapPoint }) => void) {
      if (type === "click") {
        this.clicks.delete(handler);
      }
    }

    remove() {
      this.control.remove();
    }
  }

  function Marker({ element }: { element: HTMLElement }) {
    return {
      setLngLat(point: [number, number]) {
        element.dataset.point = point.join(",");

        return this;
      },
      addTo(map: MapSurface) {
        map.getContainer().append(element);

        return this;
      },
      remove() {
        element.remove();
      },
    };
  }

  return { Map: MapSurface, Marker, getWorkerUrl: () => "offline" };
});

function ResizeObserverFixture() {
  return { observe() {}, unobserve() {}, disconnect() {} };
}

beforeEach(() => {
  Object.assign(mapPoint, { lng: 12.5, lat: 41.9 });
  upsert.mockReset();
  upsert.mockImplementation(async (input) => ({
    location: {
      ...commonLocation,
      ...input,
      id: input.id ?? "00000000-0000-4000-8000-000000000003",
      summary: input.summary ?? null,
      linked_id: input.linked_id ?? null,
      updated_at: "2026-10-01T12:00:00.000Z",
    },
  }));
  remove.mockReset();
  remove.mockResolvedValue(undefined);
  Object.assign(queryState, { isLoading: false, isError: false, empty: false });
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("ResizeObserver", ResizeObserverFixture);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("explains unavailable project links and preserves an existing relationship on save", async () => {
  render(
    <LocationEditor
      isOpen
      location={{
        ...LOCATIONS[0],
        type: "project",
        linked_id: "existing-project",
      }}
      onOpenChange={vi.fn<() => void>()}
    />,
  );
  expect(screen.getByText("Project links aren’t available yet")).toBeTruthy();
  expect(
    screen.queryByRole("combobox", { name: /Link to project/i }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Save/ }));
  await waitFor(() =>
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "project",
        linked_id: "existing-project",
      }),
    ),
  );
});

test("offers partner markers and clears an incompatible relationship when changing type", async () => {
  render(
    <LocationEditor
      isOpen
      location={{
        ...LOCATIONS[1],
        type: "missionary",
        linked_id: "existing-member",
      }}
      onOpenChange={vi.fn<() => void>()}
    />,
  );
  fireEvent.click(screen.getByRole("combobox", { name: "Marker type" }));
  const partner = screen.getByRole("option", { name: "Partner" });
  fireEvent.pointerDown(partner, { pointerType: "mouse", buttons: 1 });
  fireEvent.click(partner);
  await waitFor(() =>
    expect(
      screen.queryByRole("combobox", { name: /Link to missionary/i }),
    ).toBeNull(),
  );
  fireEvent.click(screen.getByRole("button", { name: /Save/ }));
  await waitFor(() =>
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({ type: "partner", linked_id: null }),
    ),
  );
});

describe("Locations page", () => {
  it("names the map and list view selector", () => {
    render(<LocationsPage />);
    const views = screen.getByRole("tablist", { name: "Locations view" });
    expect(within(views).getByRole("tab", { name: "Map" })).toBeTruthy();
    expect(within(views).getByRole("tab", { name: "List" })).toBeTruthy();
  });

  it("normalizes a pin dropped after panning across the antimeridian", async () => {
    Object.assign(mapPoint, { lng: 190.12345678, lat: 10.1234567 });
    render(<LocationsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Place on map" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Simulated map click" }),
    );
    const editor = await screen.findByRole("dialog", { name: "Add location" });
    const lat = within(editor).getByLabelText("Latitude");
    assert.instanceOf(lat, HTMLInputElement);
    expect(lat.value).toBe("10.123457");
    const lng = within(editor).getByLabelText("Longitude");
    assert.instanceOf(lng, HTMLInputElement);
    expect(lng.value).toBe("-169.876543");
  });

  it("opens the editor straight from Add location, with empty coordinate fields, so no map click is needed", async () => {
    render(<LocationsPage />);

    fireEvent.click(screen.getByRole("button", { name: "Add location" }));

    const editor = await screen.findByRole("dialog", { name: "Add location" });
    const latitude = within(editor).getByLabelText("Latitude");
    const longitude = within(editor).getByLabelText("Longitude");
    assert.instanceOf(latitude, HTMLInputElement);
    expect(latitude.value).toBe("");
    assert.instanceOf(longitude, HTMLInputElement);
    expect(longitude.value).toBe("");
  });

  it("explains the default Custom marker until a different type is selected", async () => {
    render(<LocationsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Add location" }));
    const editor = await screen.findByRole("dialog", { name: "Add location" });
    const help = /mark a place without linking it to another record/i;

    const marker = within(editor).getByRole("combobox", {
      name: "Marker type",
      description: help,
    });

    expect(marker.textContent).toContain("Custom");
    expect(within(editor).getByText(help)).toBeTruthy();

    fireEvent.click(marker);
    const missionary = screen.getByRole("option", { name: "Missionary" });
    fireEvent.pointerDown(missionary, { pointerType: "mouse", buttons: 1 });
    fireEvent.click(missionary);
    await within(editor).findByText("Link to missionary");
    expect(within(editor).queryByText(help)).toBeNull();
  });

  it("saves a location typed in by keyboard", async () => {
    render(<LocationsPage />);

    fireEvent.click(screen.getByRole("button", { name: "Add location" }));
    const editor = await screen.findByRole("dialog", { name: "Add location" });

    fireEvent.change(within(editor).getByLabelText("Title"), {
      target: { value: "Lima clinic" },
    });
    const latitude = within(editor).getByLabelText("Latitude");
    fireEvent.change(latitude, { target: { value: "-12.05" } });
    fireEvent.blur(latitude);
    const longitude = within(editor).getByLabelText("Longitude");
    fireEvent.change(longitude, { target: { value: "-77.04" } });
    fireEvent.blur(longitude);

    fireEvent.click(
      within(editor).getByRole("button", { name: "Save location" }),
    );

    await waitFor(() => expect(upsert).toHaveBeenCalledOnce());
    expect(upsert.mock.calls[0]?.[0]).toMatchObject({
      title: "Lima clinic",
      lat: -12.05,
      lng: -77.04,
      type: "custom",
      linked_id: null,
      status: "draft",
    });
  });

  it("does not save a location without coordinates", async () => {
    render(<LocationsPage />);

    fireEvent.click(screen.getByRole("button", { name: "Add location" }));
    const editor = await screen.findByRole("dialog", { name: "Add location" });
    fireEvent.change(within(editor).getByLabelText("Title"), {
      target: { value: "Somewhere" },
    });
    fireEvent.click(
      within(editor).getByRole("button", { name: "Save location" }),
    );

    await expect(
      within(editor).findByText("Enter a latitude."),
    ).resolves.toBeTruthy();
    expect(upsert).not.toHaveBeenCalled();
  });

  it("still lets a map click place the pin and fill the coordinates", async () => {
    render(<LocationsPage />);

    const place = screen.getByRole("button", { name: "Place on map" });
    expect(place.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(place);
    expect(place.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(
      screen.getByRole("button", { name: "Simulated map click" }),
    );

    const editor = await screen.findByRole("dialog", { name: "Add location" });
    const lat = within(editor).getByLabelText("Latitude");
    assert.instanceOf(lat, HTMLInputElement);
    expect(lat.value).toBe("41.9");
    const lng = within(editor).getByLabelText("Longitude");
    assert.instanceOf(lng, HTMLInputElement);
    expect(lng.value).toBe("12.5");
  });

  it("cancels pin placement with Escape", () => {
    render(<LocationsPage />);

    const place = screen.getByRole("button", { name: "Place on map" });
    fireEvent.click(place);
    expect(place.getAttribute("aria-pressed")).toBe("true");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(place.getAttribute("aria-pressed")).toBe("false");
  });

  it("shows only marker types present on the map in the legend", () => {
    render(<LocationsPage />);

    const legend = screen.getByRole("list", { name: "Marker types" });
    expect(within(legend).getByText("Missionary")).toBeTruthy();
    expect(within(legend).getByText("Project")).toBeTruthy();
    expect(within(legend).queryByText("Custom")).toBeNull();
    expect(within(legend).queryByText("Partner")).toBeNull();
  });

  it("does not show a marker legend when the map has no locations", () => {
    queryState.empty = true;
    render(<LocationsPage />);
    expect(screen.queryByRole("list", { name: "Marker types" })).toBeNull();
  });
});

describe("Locations list tab", () => {
  async function editFromList(
    action: "Cancel" | "Save changes",
    options: {
      filter?: string;
      via?: "name" | "actions" | "row";
    } = {},
  ) {
    const { filter = "", via = "name" } = options;
    const clinic = LOCATIONS[0];

    assert.isDefined(clinic);

    const locations = [
      ...LOCATIONS,
      ...Array.from({ length: 9 }, (_, index) => ({
        ...clinic,
        id: `clinic-${index}`,
        title: `Clinic ${index}`,
      })),
    ];

    const view = render(<LocationsPage locations={locations} />);
    const list = screen.getByRole("tab", { name: "List" });

    fireEvent.mouseDown(list);
    fireEvent.click(list);

    if (filter) {
      const search = await screen.findByRole("searchbox", {
        name: "Search locations",
      });

      fireEvent.change(search, { target: { value: filter } });
    } else {
      fireEvent.click(
        await screen.findByRole("button", { name: "Go to page 2" }),
      );
    }

    const nameButton = await screen.findByRole("button", {
      name: "Nairobi team house",
    });

    const actionsButton = await screen.findByRole("button", {
      name: "Actions for Nairobi team house",
    });

    let opener = nameButton;

    if (via === "actions") {
      opener = actionsButton;
      actionsButton.focus();
      fireEvent.click(actionsButton);
      const editItem = await screen.findByRole("menuitem", { name: "Edit" });
      editItem.focus();
      fireEvent.click(editItem);
    } else if (via === "row") {
      const row = nameButton.closest("tr");
      assert.isNotNull(row);
      document.body.focus();
      fireEvent.click(row);
    } else {
      nameButton.focus();
      fireEvent.click(nameButton);
    }

    const editor = await screen.findByRole("dialog", { name: "Edit location" });

    await waitFor(() =>
      expect(editor.contains(document.activeElement)).toBe(true),
    );
    const save = upsert.getMockImplementation();

    assert.isDefined(save);
    upsert.mockImplementationOnce(async (input) => {
      const result = await save(input);

      const refreshed = locations.map((entry) =>
        entry.id === input.id ? { ...entry, title: input.title } : entry,
      );

      view.rerender(<LocationsPage locations={refreshed} />);

      return result;
    });
    fireEvent.change(within(editor).getByLabelText("Title"), {
      target: { value: "Riverside team house" },
    });

    const button = within(editor).getByRole("button", { name: action });

    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(upsert).toHaveBeenCalledTimes(action === "Cancel" ? 0 : 1);

    return { list, opener };
  }

  it.each([
    ["Cancel", "Nairobi team house"],
    ["Save changes", "Riverside team house"],
  ] as const)(
    "returns focus to the row on page two after %s",
    async (action, name) => {
      const { opener } = await editFromList(action);

      await expect(screen.findByRole("button", { name })).resolves.toBe(opener);
      await waitFor(() => expect(document.activeElement).toBe(opener));
    },
  );

  it.each([
    ["Cancel", "Actions for Nairobi team house"],
    ["Save changes", "Actions for Riverside team house"],
  ] as const)(
    "returns focus to the row actions button on page two after %s from the Actions menu",
    async (action, name) => {
      const { opener } = await editFromList(action, { via: "actions" });

      await expect(screen.findByRole("button", { name })).resolves.toBe(opener);
      await waitFor(() => expect(document.activeElement).toBe(opener));
    },
  );

  it("returns focus to the row primary button on page two after cancelling a row-click edit", async () => {
    const { opener } = await editFromList("Cancel", { via: "row" });

    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it.each(["name", "actions"] as const)(
    "returns focus to List if a saved title no longer matches the search (%s)",
    async (via) => {
      const { list } = await editFromList("Save changes", {
        filter: "Nairobi",
        via,
      });

      await expect(
        screen.findByText("No locations match"),
      ).resolves.toBeTruthy();
      await waitFor(() => expect(document.activeElement).toBe(list));
    },
  );

  it("returns focus to List after deleting a location from the editor", async () => {
    const locations = [...LOCATIONS];
    const view = render(<LocationsPage locations={locations} />);
    const list = screen.getByRole("tab", { name: "List" });

    fireEvent.mouseDown(list);
    fireEvent.click(list);

    const actionsButton = await screen.findByRole("button", {
      name: "Actions for Nairobi team house",
    });

    actionsButton.focus();
    fireEvent.click(actionsButton);
    const editItem = await screen.findByRole("menuitem", { name: "Edit" });
    editItem.focus();
    fireEvent.click(editItem);

    const editor = await screen.findByRole("dialog", { name: "Edit location" });
    remove.mockImplementationOnce(async (id: string) => {
      view.rerender(
        <LocationsPage
          locations={locations.filter((entry) => entry.id !== id)}
        />,
      );
    });
    fireEvent.click(
      within(editor).getByRole("button", { name: "Delete location" }),
    );

    const confirm = await screen.findByRole("alertdialog", {
      name: "Delete Nairobi team house?",
    });

    fireEvent.click(
      within(confirm).getByRole("button", { name: "Delete location" }),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(list));
  });

  it("asks before deleting a location from the list", async () => {
    render(<LocationsPage />);

    fireEvent.mouseDown(screen.getByRole("tab", { name: "List" }));
    fireEvent.click(screen.getByRole("tab", { name: "List" }));
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Actions for Nairobi team house",
      }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));

    const confirm = await screen.findByRole("alertdialog", {
      name: "Delete Nairobi team house?",
    });

    expect(
      within(confirm).getByRole("button", { name: "Delete location" }),
    ).toBeTruthy();
    expect(within(confirm).queryByText(/public map/i)).toBeNull();
  });
});

test("does not promise a public map, which AL-2680 removed with Where we work", async () => {
  const [location] = LOCATIONS;
  assert.isDefined(location);
  render(
    <LocationEditor
      isOpen
      location={location}
      onOpenChange={vi.fn<() => void>()}
    />,
  );
  expect(screen.queryByText(/public map/i)).toBeNull();
  expect(screen.getByText("No public page shows locations yet.")).toBeTruthy();
  cleanup();
  render(<LocationsPage />);
  expect(
    screen.getByText("Where missionaries serve and projects run."),
  ).toBeTruthy();
  expect(screen.queryByText(/public map/i)).toBeNull();
  cleanup();
  queryState.empty = true;
  render(<LocationsPage />);
  expect(screen.getByText("No locations yet")).toBeTruthy();
  expect(screen.queryByText(/public map/i)).toBeNull();
});

test("switches from List to Map to place a pin and clears pick mode on List or the toggle", async () => {
  render(<LocationsPage />);
  const list = screen.getByRole("tab", { name: "List" });
  fireEvent.mouseDown(list);
  fireEvent.click(list);
  const place = screen.getByRole("button", { name: "Place on map" });
  fireEvent.click(place);
  expect(
    screen.getByRole("tab", { name: "Map" }).getAttribute("aria-selected"),
  ).toBe("true");
  expect(screen.getByRole("status").textContent).toContain("Click the map");
  fireEvent.mouseDown(list);
  fireEvent.click(list);
  expect(place.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(place);
  fireEvent.click(place);
  expect(place.getAttribute("aria-pressed")).toBe("false");
});

test("offers the same Try again action in Map and List when locations fail to load", async () => {
  queryState.isError = true;
  render(<LocationsPage />);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(refetch).toHaveBeenCalledOnce();

  const list = screen.getByRole("tab", { name: "List" });
  fireEvent.mouseDown(list);
  fireEvent.click(list);
  const panel = await screen.findByRole("tabpanel", { name: "List" });
  fireEvent.click(within(panel).getByRole("button", { name: "Try again" }));
  expect(refetch).toHaveBeenCalledTimes(2);
});

test("shows map loading, a retryable failure and the first-location action", async () => {
  queryState.isLoading = true;
  const { rerender } = render(<LocationsPage />);
  expect(screen.getByRole("status").textContent).toBe("Loading locations…");
  queryState.isLoading = false;
  queryState.isError = true;
  rerender(<LocationsPage />);
  expect(screen.getByRole("alert").textContent).toContain(
    "Locations could not load",
  );
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(refetch).toHaveBeenCalledWith();
  queryState.isError = false;
  queryState.empty = true;
  rerender(<LocationsPage />);
  expect(screen.getByText("No locations yet")).toBeTruthy();
  const entry = screen.getAllByRole("button", { name: "Add location" })[1];
  assert.isDefined(entry);
  fireEvent.click(entry);
  await expect(
    screen.findByRole("dialog", { name: "Add location" }),
  ).resolves.toBeTruthy();
});

test("links and keeps the oldest worker of a 10,001-worker directory", async () => {
  const missionaries = Array.from({ length: 10_001 }, (_, index) => ({
    id: `worker-${index + 1}`,
    full_name: index === 0 ? "Oldest Worker" : `Worker ${index + 1}`,
  }));

  const { rerender } = render(
    <LocationForm
      isOpen
      location={{ ...LOCATIONS[1], linked_id: "worker-1" }}
      onOpenChange={vi.fn<() => void>()}
      linkedEntities={{ missionaries, projects: [] }}
      upsertLocation={upsert}
      isSaving={false}
    />,
  );

  const picker = screen.getByRole("combobox", { name: "Link to missionary" });
  expect(picker.textContent).toContain("Oldest Worker");
  fireEvent.click(screen.getByRole("button", { name: /Save/ }));
  await waitFor(() =>
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({ linked_id: "worker-1" }),
    ),
  );

  upsert.mockClear();
  rerender(
    <LocationForm
      isOpen
      location={{ ...LOCATIONS[1], id: "loc-3", linked_id: "worker-10001" }}
      onOpenChange={vi.fn<() => void>()}
      linkedEntities={{ missionaries, projects: [] }}
      upsertLocation={upsert}
      isSaving={false}
    />,
  );
  fireEvent.click(screen.getByRole("combobox", { name: "Link to missionary" }));
  fireEvent.change(
    await screen.findByRole("combobox", { name: "Search Link to missionary" }),
    { target: { value: "Oldest" } },
  );
  const oldest = await screen.findByRole("option", { name: "Oldest Worker" });
  fireEvent.pointerDown(oldest, { pointerType: "mouse", buttons: 1 });
  fireEvent.click(oldest);
  fireEvent.click(screen.getByRole("button", { name: /Save/ }));
  await waitFor(() =>
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({ linked_id: "worker-1" }),
    ),
  );
}, 60_000);

test("preserves a failed save and lets the same draft retry", async () => {
  upsert.mockRejectedValueOnce(new Error("Save failed"));
  const close = vi.fn<() => void>();
  render(
    <LocationEditor
      isOpen
      location={{ ...LOCATIONS[0], type: "project" }}
      onOpenChange={close}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await expect(screen.findByText("Save failed")).resolves.toBeTruthy();
  expect(close).not.toHaveBeenCalled();
  const title = screen.getByLabelText("Title");
  assert.instanceOf(title, HTMLInputElement);
  expect(title.value).toBe("Amazon Medical Center");
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(close).toHaveBeenCalledWith(false));
});

test("a document Escape dismisses only the delete confirmation and keeps the location draft", async () => {
  render(<LocationsPage />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Edit Amazon Medical Center" }),
  );
  const editor = await screen.findByRole("dialog", { name: "Edit location" });
  const title = within(editor).getByLabelText("Title");
  assert.instanceOf(title, HTMLInputElement);
  fireEvent.change(title, { target: { value: "Revised title" } });

  const trigger = within(editor).getByRole("button", {
    name: "Delete location",
  });

  trigger.focus();
  fireEvent.click(trigger);

  const confirm = await screen.findByRole("alertdialog", {
    name: "Delete Amazon Medical Center?",
  });

  const cancel = within(confirm).getByRole("button", { name: "Cancel" });
  await waitFor(() => expect(document.activeElement).toBe(cancel));
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(screen.getByRole("dialog", { name: "Edit location" })).toBe(editor);
  expect(title.value).toBe("Revised title");
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(remove).not.toHaveBeenCalled();
  expect(upsert).not.toHaveBeenCalled();
});

test("keeps a failed delete confirmation open for retry", async () => {
  remove.mockRejectedValueOnce(new Error("Delete failed"));
  render(<LocationsPage />);
  fireEvent.mouseDown(screen.getByRole("tab", { name: "List" }));
  fireEvent.click(screen.getByRole("tab", { name: "List" }));
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Actions for Nairobi team house",
    }),
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
  const confirm = await screen.findByRole("alertdialog");
  fireEvent.click(
    within(confirm).getByRole("button", { name: "Delete location" }),
  );
  await expect(
    within(confirm).findByText("Delete failed"),
  ).resolves.toBeTruthy();
  fireEvent.click(
    within(confirm).getByRole("button", { name: "Delete location" }),
  );
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});

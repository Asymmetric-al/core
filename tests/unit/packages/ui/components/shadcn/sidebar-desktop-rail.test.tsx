// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  Sidebar,
  SidebarContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from "../../../../../../packages/ui/components/shadcn/sidebar";

import type { ComponentProps } from "react";

beforeEach(() => {
  vi.stubGlobal("innerWidth", 1280);
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Rail({
  tooltip,
  ...provider
}: Omit<ComponentProps<typeof SidebarProvider>, "children"> & {
  tooltip?: ComponentProps<typeof SidebarMenuButton>["tooltip"];
}) {
  return (
    <SidebarProvider {...provider}>
      <Sidebar collapsible="icon">
        <SidebarContent>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton tooltip={tooltip}>Home</SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarContent>
      </Sidebar>
      <SidebarTrigger />
    </SidebarProvider>
  );
}

function railState() {
  return document
    .querySelector('[data-slot="sidebar"][data-state]')
    ?.getAttribute("data-state");
}

describe("Sidebar on wide screens", () => {
  it("collapses and expands the rail from its trigger", () => {
    render(<Rail />);

    expect(railState()).toBe("expanded");
    fireEvent.click(screen.getByRole("button", { name: /toggle sidebar/i }));
    expect(railState()).toBe("collapsed");
    fireEvent.click(screen.getByRole("button", { name: /toggle sidebar/i }));
    expect(railState()).toBe("expanded");
  });

  it("asks a controlling owner to change the rail instead of changing it", () => {
    const onOpenChange = vi.fn<() => void>();
    render(<Rail open onOpenChange={onOpenChange} />);

    fireEvent.click(screen.getByRole("button", { name: /toggle sidebar/i }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(railState()).toBe("expanded");
  });

  it.each([
    ["a sentence", "Home page"],
    ["tooltip props", { children: "Home page" }],
  ])("names a collapsed item's tooltip from %s", async (_name, tooltip) => {
    render(<Rail defaultOpen={false} tooltip={tooltip} />);

    fireEvent.pointerEnter(screen.getByRole("button", { name: "Home" }));
    fireEvent.mouseEnter(screen.getByRole("button", { name: "Home" }));
    fireEvent.mouseMove(screen.getByRole("button", { name: "Home" }));

    await waitFor(() => expect(screen.getByText("Home page")).toBeTruthy());
  });

  it("gives an item with an empty tooltip none", async () => {
    render(<Rail defaultOpen={false} tooltip="" />);

    fireEvent.pointerEnter(screen.getByRole("button", { name: "Home" }));
    fireEvent.mouseEnter(screen.getByRole("button", { name: "Home" }));
    fireEvent.mouseMove(screen.getByRole("button", { name: "Home" }));

    await new Promise((resolve) => {
      setTimeout(resolve, 900);
    });

    expect(document.querySelector('[data-slot="tooltip-content"]')).toBeNull();
  });
});

// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ImageUpload } from "../../../../packages/ui/components/primitives/image-upload";
import { Badge } from "../../../../packages/ui/components/shadcn/badge";
import { BreadcrumbLink } from "../../../../packages/ui/components/shadcn/breadcrumb";
import { Button } from "../../../../packages/ui/components/shadcn/button";
import {
  ButtonGroupSeparator,
  ButtonGroupText,
} from "../../../../packages/ui/components/shadcn/button-group";
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
} from "../../../../packages/ui/components/shadcn/carousel";
import {
  Item,
  ItemSeparator,
} from "../../../../packages/ui/components/shadcn/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "../../../../packages/ui/components/shadcn/select";
import {
  SidebarGroupAction,
  SidebarGroupLabel,
  SidebarInput,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuSubButton,
  SidebarProvider,
  SidebarSeparator,
  SidebarTrigger,
} from "../../../../packages/ui/components/shadcn/sidebar";

import type { CarouselApi } from "../../../../packages/ui/components/shadcn/carousel";

function desktopSidebar() {
  vi.stubGlobal("innerWidth", 1024);
  vi.stubGlobal("matchMedia", (media: string) =>
    Object.assign(new EventTarget(), { media, matches: false }),
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("shared Base UI composition", () => {
  it("forwards the select trigger ref and lends its name to the open listbox", async () => {
    const ref = createRef<HTMLButtonElement>();

    const view = render(
      <Select>
        <SelectTrigger ref={ref} aria-label="Choose city">
          City
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="rome">Rome</SelectItem>
        </SelectContent>
      </Select>,
    );

    const trigger = screen.getByRole("combobox", { name: "Choose city" });

    expect(ref.current).toBe(trigger);
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    await expect(
      screen.findByRole("listbox", { name: "Choose city" }),
    ).resolves.toBeTruthy();
    view.unmount();
    expect(ref.current).toBeNull();
  });

  it("forwards a select trigger callback ref and runs the cleanup it returns", () => {
    const attached: (HTMLButtonElement | null)[] = [];
    let cleanups = 0;

    const view = render(
      <Select>
        <SelectTrigger
          ref={(element) => {
            attached.push(element);

            return () => {
              cleanups += 1;
            };
          }}
          aria-label="Choose city"
        >
          City
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="rome">Rome</SelectItem>
        </SelectContent>
      </Select>,
    );

    const trigger = screen.getByRole("combobox", { name: "Choose city" });

    expect(attached.length).toBeGreaterThan(0);
    expect(new Set(attached)).toEqual(new Set([trigger]));
    view.unmount();
    expect(new Set(attached)).toEqual(new Set([trigger]));
    expect(cleanups).toBe(attached.length);
  });

  it.each([
    ["Badge", Badge],
    ["BreadcrumbLink", BreadcrumbLink],
    ["ButtonGroupText", ButtonGroupText],
    ["Item", Item],
    ["SidebarGroupLabel", SidebarGroupLabel],
    ["SidebarMenuSubButton", SidebarMenuSubButton],
  ] as const)(
    "%s composes a render target's refs, attributes, handlers and styles",
    (_, Component) => {
      const ref = createRef<HTMLElement>();
      const targetRef = createRef<HTMLAnchorElement>();
      const calls: string[] = [];
      render(
        <Component
          ref={(element: HTMLElement | null) => {
            ref.current = element;
          }}
          className="caller"
          style={{ color: "red", marginTop: 2 }}
          onClick={() => {
            calls.push("caller");
          }}
          render={
            <a
              ref={targetRef}
              href="#destination"
              className="target"
              style={{ color: "blue" }}
              onClick={() => {
                calls.push("target");
              }}
            >
              Destination
            </a>
          }
        />,
      );
      const link = screen.getByRole("link", { name: "Destination" });
      expect(ref.current).toBe(link);
      expect(targetRef.current).toBe(link);
      expect(link.getAttribute("href")).toBe("#destination");
      expect(link.classList.contains("caller")).toBe(true);
      expect(link.classList.contains("target")).toBe(true);
      expect(link.style.color).toBe("blue");
      expect(link.style.marginTop).toBe("2px");
      fireEvent.click(link);
      expect(calls).toEqual(["target", "caller"]);
    },
  );

  it("preserves a custom upload Button's state classes, name, disabled state and ref", () => {
    const ref = createRef<HTMLButtonElement>();
    render(
      <ImageUpload onChange={() => undefined}>
        <Button
          ref={ref}
          disabled
          aria-label="Choose portrait"
          className={(state) =>
            state.disabled ? "upload-disabled" : "upload-ready"
          }
        >
          +
        </Button>
      </ImageUpload>,
    );
    const button = screen.getByRole("button", { name: "Choose portrait" });
    expect(ref.current).toBe(button);
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(button.classList.contains("upload-disabled")).toBe(true);
  });

  it("honors Base UI handler cancellation before opening a custom upload picker", () => {
    const picker = vi
      .spyOn(HTMLInputElement.prototype, "click")
      .mockReturnValue(undefined);

    render(
      <ImageUpload onChange={() => undefined}>
        <Button onClick={(event) => event.preventBaseUIHandler()}>
          Choose portrait
        </Button>
      </ImageUpload>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Choose portrait" }));
    expect(picker).not.toHaveBeenCalled();
    picker.mockRestore();
  });

  it("preserves sidebar render state and refs through tooltip composition", () => {
    const ref = createRef<HTMLButtonElement>();

    desktopSidebar();

    type SidebarRender = Exclude<
      NonNullable<React.ComponentProps<typeof SidebarMenuButton>["render"]>,
      React.ReactElement
    >;

    const renderTarget = vi.fn<SidebarRender>((props, state) => (
      <button type="button" {...props} data-render-size={state.size} />
    ));

    render(
      <SidebarProvider>
        <SidebarMenuButton
          ref={ref}
          size="lg"
          isActive
          tooltip="Projects"
          render={(props, state) => renderTarget(props, state)}
        >
          Projects
        </SidebarMenuButton>
      </SidebarProvider>,
    );
    const button = screen.getByRole("button", { name: "Projects" });
    expect(ref.current).toBe(button);
    expect(renderTarget).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        slot: "sidebar-menu-button",
        size: "lg",
        active: "true",
      }),
    );
    expect(button.getAttribute("data-render-size")).toBe("lg");
  });

  it.each([
    ["group action", SidebarGroupAction],
    ["menu action", SidebarMenuAction],
    ["menu button", SidebarMenuButton],
  ] as const)(
    "the sidebar %s does not accidentally submit its containing form",
    (_, Component) => {
      desktopSidebar();

      const submit = vi.fn((event: React.SubmitEvent<HTMLFormElement>) =>
        event.preventDefault(),
      );

      render(
        <SidebarProvider>
          <form onSubmit={submit}>
            <Component>Open tools</Component>
          </form>
        </SidebarProvider>,
      );
      fireEvent.click(screen.getByRole("button", { name: "Open tools" }));
      expect(submit).not.toHaveBeenCalled();
    },
  );

  it("lets callers cancel sidebar toggling through the Base UI event contract", () => {
    desktopSidebar();
    const change = vi.fn<() => void>();
    render(
      <SidebarProvider onOpenChange={change}>
        <SidebarTrigger onClick={(event) => event.preventBaseUIHandler()} />
      </SidebarProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    expect(change).not.toHaveBeenCalled();
  });

  it("preserves primitive className callbacks through separator compositions", () => {
    render(
      <>
        <ButtonGroupSeparator
          className={(state) => `group-${state.orientation}`}
        />
        <ItemSeparator className={(state) => `item-${state.orientation}`} />
        <SidebarSeparator
          className={(state) => `sidebar-${state.orientation}`}
        />
      </>,
    );
    expect(document.querySelector(".group-vertical")).not.toBeNull();
    expect(document.querySelector(".item-horizontal")).not.toBeNull();
    expect(document.querySelector(".sidebar-horizontal")).not.toBeNull();
  });

  it("reflects Embla navigation on handoff, selection and reinitialization", () => {
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe = vi.fn();
        disconnect = vi.fn();
      },
    );

    vi.stubGlobal("matchMedia", vi.fn());

    const attach = vi.fn((api: CarouselApi) => {
      if (api) {
        vi.spyOn(api, "canScrollNext").mockReturnValue(true);
        vi.spyOn(api, "canScrollPrev").mockReturnValue(false);
      }
    });

    render(
      <Carousel
        opts={{ watchResize: false, watchSlides: false, watchDrag: false }}
        setApi={attach}
      >
        <CarouselContent>
          <CarouselItem>One</CarouselItem>
          <CarouselItem>Two</CarouselItem>
        </CarouselContent>
        <CarouselPrevious />
        <CarouselNext />
      </Carousel>,
    );

    const api = attach.mock.calls[0]?.[0];

    if (!api) {
      throw new Error("Expected an Embla instance");
    }

    const next = screen.getByRole("button", { name: "Next slide" });

    const previous = screen.getByRole("button", { name: "Previous slide" });

    expect(attach).toHaveBeenCalledOnce();
    expect(next).toHaveProperty("disabled", false);
    expect(previous).toHaveProperty("disabled", true);

    vi.mocked(api.canScrollNext).mockReturnValue(false);
    vi.mocked(api.canScrollPrev).mockReturnValue(true);
    act(() => {
      api.emit("select");
    });

    expect(next).toHaveProperty("disabled", true);
    expect(previous).toHaveProperty("disabled", false);

    vi.mocked(api.canScrollNext).mockReturnValue(true);
    act(() => {
      api.emit("reInit");
    });
    expect(next).toHaveProperty("disabled", false);
  });

  it("preserves disabled state classes through sidebar and carousel compositions", () => {
    desktopSidebar();
    render(
      <>
        <SidebarProvider>
          <SidebarTrigger
            disabled
            className={(state) =>
              state.disabled ? "trigger-disabled" : "trigger-enabled"
            }
          />
          <SidebarInput
            aria-label="Search"
            disabled
            className={(state) =>
              state.disabled ? "input-disabled" : "input-enabled"
            }
          />
        </SidebarProvider>
        <Carousel>
          <CarouselPrevious
            className={(state) =>
              state.disabled ? "previous-disabled" : "previous-enabled"
            }
          />
          <CarouselNext
            className={(state) =>
              state.disabled ? "next-disabled" : "next-enabled"
            }
          />
        </Carousel>
      </>,
    );
    expect(document.querySelector(".trigger-disabled")).not.toBeNull();
    expect(document.querySelector(".input-disabled")).not.toBeNull();
    expect(document.querySelector(".previous-disabled")).not.toBeNull();
    expect(document.querySelector(".next-disabled")).not.toBeNull();
  });
});

// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { Profiler, StrictMode } from "react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { AuthShell } from "../../../../packages/ui/components/auth/auth-primitives";
import { AuthScreenSkeleton } from "../../../../packages/ui/components/auth/AuthScreenSkeleton";
import {
  SIGN_IN_MOTION_LIMIT_SECONDS,
  SIGN_IN_SWAY_REACH,
} from "../../../../packages/ui/components/auth/sign-in-shader";
import { SIGN_IN_SHADER_STILL_TIME } from "../../../../packages/ui/components/auth/sign-in-shader-source";
import { SignInBackdrop } from "../../../../packages/ui/components/auth/SignInBackdrop";

const STILLS = { narrow: "/still-narrow.webp", wide: "/still-wide.webp" };
const FRAME_MS = 1000 / 30;
const MUTED = "rgb(242, 243, 245)";

const PAINTABLE = new Map([
  ["transparent", [0, 0, 0, 0]],
  [MUTED, [242, 243, 245, 255]],
]);

interface Readback {
  pixel: number[];
  held: PromiseWithResolvers<undefined> | null;
}

function createFakeGpu() {
  const lost = Promise.withResolvers<{ reason: string; message: string }>();
  const errorListeners = new Set<(event: unknown) => void>();
  const uniforms: number[][] = [];

  const readback: Readback = {
    pixel: [244, 236, 250, 255],
    held: null,
  };

  let destroyed = false;

  const probe = {
    mapAsync: vi.fn(() => {
      if (destroyed) {
        return Promise.reject(
          new DOMException("Device destroyed", "AbortError"),
        );
      }

      return readback.held?.promise ?? Promise.resolve(undefined);
    }),
    getMappedRange: vi.fn(() => new Uint8Array(readback.pixel).buffer),
    unmap: vi.fn(),
    destroy: vi.fn(),
  };

  const pass = {
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    draw: vi.fn(),
    end: vi.fn(),
  };

  const encoder = {
    beginRenderPass: vi.fn(() => pass),
    copyTextureToBuffer: vi.fn<GPUCommandEncoder["copyTextureToBuffer"]>(),
    finish: vi.fn(() => ({})),
  };

  const device = {
    limits: { maxTextureDimension2D: 8192 },
    lost: lost.promise,
    addEventListener: vi.fn(
      (_type: string, listener: (event: unknown) => void) =>
        errorListeners.add(listener),
    ),
    removeEventListener: vi.fn(
      (_type: string, listener: (event: unknown) => void) =>
        errorListeners.delete(listener),
    ),
    destroy: vi.fn(() => {
      destroyed = true;
      readback.held?.reject(new DOMException("Device destroyed", "AbortError"));
      lost.resolve({ reason: "destroyed", message: "" });
    }),
    createBuffer: vi.fn(({ usage }: { usage: number }) =>
      usage & 0x00_01 ? probe : { destroy: vi.fn() },
    ),
    createShaderModule: vi.fn(() => ({})),
    createRenderPipelineAsync: vi.fn(() =>
      Promise.resolve({ getBindGroupLayout: () => ({}) }),
    ),
    createBindGroup: vi.fn(() => ({})),
    createCommandEncoder: vi.fn(() => encoder),
    queue: {
      writeBuffer: vi.fn(
        (_buffer: unknown, _offset: number, data: Float32Array) =>
          uniforms.push([...data]),
      ),
      submit: vi.fn(),
    },
  };

  const adapter = { requestDevice: vi.fn(() => Promise.resolve(device)) };

  const gpu = {
    requestAdapter: vi.fn((): Promise<typeof adapter | null> =>
      Promise.resolve(adapter),
    ),
    getPreferredCanvasFormat: vi.fn(() => "bgra8unorm"),
  };

  const context = {
    configure: vi.fn<GPUCanvasContext["configure"]>(),
    unconfigure: vi.fn<GPUCanvasContext["unconfigure"]>(),
    getCurrentTexture: vi.fn(() => ({ createView: () => ({ label: "" }) })),
  } satisfies Pick<GPUCanvasContext, "configure" | "unconfigure"> & {
    getCurrentTexture: () => Pick<GPUTexture, "createView">;
  };

  return {
    gpu,
    adapter,
    device,
    context,
    probe,
    pass,
    encoder,
    readback,
    times: () => uniforms.map((data) => data[2] ?? Number.NaN),
    lastUniforms: () => uniforms.at(-1) ?? [],
    loseDevice: () => lost.resolve({ reason: "unknown", message: "gone" }),
    raiseUncapturedError: () => {
      const event = { preventDefault: vi.fn(), error: { message: "bad" } };

      for (const listener of errorListeners) {
        listener(event);
      }

      return event;
    },
  };
}

type FakeGpu = ReturnType<typeof createFakeGpu>;

const frames = new Map<number, FrameRequestCallback>();
const motionListeners = new Set<() => void>();
const ultrawideListeners = new Set<() => void>();
const resizeDisconnect = vi.fn();
let nextFrameId = 1;
let clock = 0;
let prefersReducedMotion = false;
let ultrawide = false;
let layerBackground = MUTED;
let fake: FakeGpu;

function backdropLayer(container: HTMLElement) {
  const layer = container.querySelector<HTMLElement>(
    '[data-slot="sign-in-backdrop"]',
  );

  if (!layer) {
    throw new Error("The backdrop layer is missing.");
  }

  return layer;
}

function runFrames(count: number, stepMs = FRAME_MS) {
  for (let index = 0; index < count; index += 1) {
    clock += stepMs;
    const frameTime = clock;
    const pending = [...frames.values()];
    frames.clear();
    act(() => {
      for (const onFrame of pending) {
        onFrame(frameTime);
      }
    });
  }
}

function runUntilSettled(container: HTMLElement, stepMs = FRAME_MS) {
  for (let index = 0; index < 1000; index += 1) {
    if (backdropLayer(container).dataset.state !== "animating") {
      return index;
    }

    runFrames(1, stepMs);
  }

  throw new Error("The backdrop never settled.");
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

function setReducedMotion(next: boolean) {
  prefersReducedMotion = next;
  act(() => {
    const pending = [...motionListeners];

    for (const listener of pending) {
      listener();
    }
  });
}

function setUltrawide(next: boolean) {
  ultrawide = next;
  act(() => {
    const pending = [...ultrawideListeners];

    for (const listener of pending) {
      listener();
    }
  });
}

function canvasClasses(container: HTMLElement) {
  return container.querySelector("canvas")?.className ?? "";
}

function renderBackdrop() {
  return render(
    <SignInBackdrop stills={STILLS}>
      <main data-slot="auth-shell">
        <button type="button">Sign in</button>
      </main>
    </SignInBackdrop>,
  );
}

async function renderRevealedBackdrop() {
  const view = renderBackdrop();
  await vi.waitFor(() =>
    expect(fake.context.configure).toHaveBeenCalledWith(
      expect.objectContaining({
        device: fake.device,
        format: "bgra8unorm",
      }),
    ),
  );
  runFrames(1);
  await flush();
  expect(backdropLayer(view.container).dataset.state).toBe("animating");

  return view;
}

beforeEach(() => {
  frames.clear();
  motionListeners.clear();
  ultrawideListeners.clear();
  nextFrameId = 1;
  clock = 0;
  prefersReducedMotion = false;
  ultrawide = false;
  layerBackground = MUTED;
  fake = createFakeGpu();
  Object.defineProperty(navigator, "gpu", {
    configurable: true,
    get: () => fake.gpu,
  });

  vi.stubGlobal("requestAnimationFrame", (onFrame: FrameRequestCallback) => {
    const id = nextFrameId;
    nextFrameId += 1;
    frames.set(id, onFrame);

    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames.delete(id);
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private readonly onResize: ResizeObserverCallback;
      constructor(onResize: ResizeObserverCallback) {
        this.onResize = onResize;
      }
      observe(target: Element) {
        const contentRect = new DOMRectReadOnly(0, 0, 800, 600);
        const size = [{ blockSize: 600, inlineSize: 800 }];
        this.onResize(
          [
            {
              target,
              contentRect,
              borderBoxSize: size,
              contentBoxSize: size,
              devicePixelContentBoxSize: size,
            },
          ],
          this,
        );
      }
      unobserve() {}
      disconnect = resizeDisconnect;
    },
  );

  function IntersectionObserver() {
    return { observe() {}, disconnect() {} };
  }

  vi.stubGlobal("IntersectionObserver", IntersectionObserver);
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => {
      const ultrawideQuery = query.includes("aspect-ratio >");
      const listeners = ultrawideQuery ? ultrawideListeners : motionListeners;

      return {
        get matches() {
          return ultrawideQuery ? ultrawide : prefersReducedMotion;
        },
        addEventListener: (_type: string, listener: () => void) =>
          listeners.add(listener),
        removeEventListener: (_type: string, listener: () => void) =>
          listeners.delete(listener),
      };
    }),
  );
  const computedStyle = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((element) =>
    element instanceof HTMLElement &&
    element.dataset.slot === "sign-in-backdrop"
      ? Object.assign(document.createElement("div").style, {
          backgroundColor: layerBackground,
        })
      : computedStyle(element),
  );
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext");

  vi.mocked(getContext, { partial: true, deep: true }).mockImplementation(
    (type) => {
      if (type === "2d") {
        let fill = "transparent";

        return {
          get fillStyle() {
            return fill;
          },
          set fillStyle(value: string) {
            if (PAINTABLE.has(value)) {
              fill = value;
            }
          },
          fillRect: vi.fn<CanvasRenderingContext2D["fillRect"]>(),
          getImageData: () => ({
            data: new Uint8ClampedArray(PAINTABLE.get(fill) ?? [0, 0, 0, 0]),
          }),
        } satisfies Pick<CanvasRenderingContext2D, "fillRect" | "fillStyle"> & {
          getImageData: (
            ...args: Parameters<CanvasRenderingContext2D["getImageData"]>
          ) => Pick<ImageData, "data">;
        };
      }

      return type === "webgpu" ? fake.context : null;
    },
  );
});

afterEach(() => {
  cleanup();
  document.documentElement.classList.remove("dark");
  Reflect.deleteProperty(navigator, "gpu");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resizeDisconnect.mockClear();
});

describe("SignInBackdrop", () => {
  it("shows the still behind usable content before any shader loads", () => {
    const { container } = renderBackdrop();
    const layer = backdropLayer(container);

    expect(layer.getAttribute("aria-hidden")).toBe("true");
    expect(layer.className).toContain("pointer-events-none");
    expect(layer.style.getPropertyValue("--sign-in-still-wide")).toBe(
      'url("/still-wide.webp")',
    );
    expect(layer.dataset.state).toBe("still");
    expect(canvasClasses(container)).toContain("opacity-0");
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it.each([
    ["the sign-in screen", <AuthShell key="shell">Form</AuthShell>],
    [
      "its loading state",
      <AuthScreenSkeleton key="skeleton" label="Loading sign-in" />,
    ],
  ])("lets %s show the backdrop through", (_name, child) => {
    const { container } = render(
      <SignInBackdrop stills={STILLS}>{child}</SignInBackdrop>,
    );

    const wrapper = backdropLayer(container).parentElement;
    const shell = container.querySelector('[data-slot="auth-shell"]');

    expect(shell?.parentElement).toBe(wrapper);
    expect(wrapper?.className).toContain(
      "*:data-[slot=auth-shell]:bg-transparent",
    );
  });

  it("never asks for a GPU while reduced motion is requested", async () => {
    prefersReducedMotion = true;
    const { container } = renderBackdrop();
    await flush();

    expect(fake.gpu.requestAdapter).not.toHaveBeenCalled();
    expect(backdropLayer(container).dataset.state).toBe("still");
  });

  it("starts once reduced motion is switched off", async () => {
    prefersReducedMotion = true;
    renderBackdrop();
    await flush();

    setReducedMotion(false);

    await vi.waitFor(() =>
      expect(fake.context.configure).toHaveBeenCalledWith(
        expect.objectContaining({
          device: fake.device,
          format: "bgra8unorm",
        }),
      ),
    );
    expect(fake.gpu.requestAdapter).toHaveBeenCalledOnce();
  });

  it("keeps the still on windows wider than the 4:1 still", async () => {
    ultrawide = true;
    const { container } = renderBackdrop();
    await flush();

    expect(fake.gpu.requestAdapter).not.toHaveBeenCalled();
    expect(backdropLayer(container).dataset.state).toBe("still");
  });

  it("starts once an ultrawide window narrows to the still's frame", async () => {
    ultrawide = true;
    renderBackdrop();
    await flush();

    setUltrawide(false);

    await vi.waitFor(() =>
      expect(fake.context.configure).toHaveBeenCalledWith(
        expect.objectContaining({
          device: fake.device,
          format: "bgra8unorm",
        }),
      ),
    );
    expect(fake.gpu.requestAdapter).toHaveBeenCalledOnce();
  });

  it("returns to the still when the window becomes wider than 4:1 mid-sway", async () => {
    const { container } = await renderRevealedBackdrop();

    setUltrawide(true);
    await flush();

    expect(backdropLayer(container).dataset.state).toBe("still");
    expect(fake.device.destroy).toHaveBeenCalledOnce();
    expect(frames.size).toBe(0);
  });

  it("keeps the still when the browser has no WebGPU", async () => {
    Reflect.deleteProperty(navigator, "gpu");
    const { container } = renderBackdrop();

    await vi.waitFor(() =>
      expect(backdropLayer(container).dataset.state).toBe("failed"),
    );
    expect(canvasClasses(container)).toContain("opacity-0");
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
  });

  it("keeps the still when no adapter is available", async () => {
    fake.gpu.requestAdapter.mockResolvedValue(null);
    const { container } = renderBackdrop();

    await vi.waitFor(() =>
      expect(backdropLayer(container).dataset.state).toBe("failed"),
    );
    expect(fake.adapter.requestDevice).not.toHaveBeenCalled();
  });

  it("keeps the still when the device cannot be created", async () => {
    fake.adapter.requestDevice.mockRejectedValue(new Error("no device"));
    const { container } = renderBackdrop();

    await vi.waitFor(() =>
      expect(backdropLayer(container).dataset.state).toBe("failed"),
    );
  });

  it("keeps the still and releases the device when the pipeline fails", async () => {
    fake.device.createRenderPipelineAsync.mockRejectedValue(
      new Error("invalid shader"),
    );
    const { container } = renderBackdrop();

    await vi.waitFor(() =>
      expect(backdropLayer(container).dataset.state).toBe("failed"),
    );
    expect(fake.device.destroy).toHaveBeenCalledWith();
    expect(fake.context.configure).not.toHaveBeenCalled();
  });

  it("keeps the still without asking for a GPU when the page colour is unreadable", async () => {
    layerBackground = "";
    const { container } = renderBackdrop();

    await vi.waitFor(() =>
      expect(backdropLayer(container).dataset.state).toBe("failed"),
    );
    expect(fake.gpu.requestAdapter).not.toHaveBeenCalled();
  });

  it("blends the field into the resolved page colour in the light theme", async () => {
    await renderRevealedBackdrop();
    const data = fake.lastUniforms();

    expect(data[3]).toBe(1);
    const muted = [242, 243, 245].map((channel) => channel / 255);

    for (const [index, channel] of muted.entries()) {
      expect(data[4 + index]).toBeCloseTo(channel, 5);
      expect(data[8 + index]).toBeCloseTo(channel, 5);
    }
  });

  it("follows a dark document theme", async () => {
    document.documentElement.classList.add("dark");
    await renderRevealedBackdrop();

    expect(fake.lastUniforms()[3]).toBe(0);
  });

  it("reveals the canvas only after the first frame is read back", async () => {
    const readBack = Promise.withResolvers<undefined>();
    fake.readback.held = readBack;
    const { container } = renderBackdrop();
    await vi.waitFor(() =>
      expect(fake.context.configure).toHaveBeenCalledWith(
        expect.objectContaining({
          device: fake.device,
          format: "bgra8unorm",
        }),
      ),
    );

    runFrames(1);
    await flush();

    const configuration = fake.context.configure.mock.calls[0]?.[0];
    const destination = fake.encoder.copyTextureToBuffer.mock.calls[0]?.[1];
    expect(configuration).toBeDefined();
    expect(destination).toBeDefined();
    expect((configuration?.usage ?? 0) & 0x10).toBeTruthy();
    expect((configuration?.usage ?? 0) & 0x01).toBeTruthy();
    expect((destination?.bytesPerRow ?? 0) % 256).toBe(0);
    const callOrder = fake.probe.mapAsync.mock.invocationCallOrder[0];
    assert.isDefined(callOrder);
    expect(fake.device.queue.submit.mock.invocationCallOrder[0]).toBeLessThan(
      callOrder,
    );
    expect(fake.times()).toEqual([SIGN_IN_SHADER_STILL_TIME]);
    expect(backdropLayer(container).dataset.state).toBe("still");
    expect(canvasClasses(container)).toContain("opacity-0");

    await act(async () => readBack.resolve(undefined));

    expect(backdropLayer(container).dataset.state).toBe("animating");
    expect(canvasClasses(container)).toContain("opacity-100");
  });

  it("keeps the still when the first frame comes back blank", async () => {
    fake.readback.pixel = [0, 0, 0, 255];
    const { container } = renderBackdrop();
    await vi.waitFor(() =>
      expect(fake.context.configure).toHaveBeenCalledWith(
        expect.objectContaining({
          device: fake.device,
          format: "bgra8unorm",
        }),
      ),
    );

    runFrames(1);
    await flush();

    expect(backdropLayer(container).dataset.state).toBe("failed");
    expect(fake.context.unconfigure).toHaveBeenCalledWith();
    expect(fake.device.destroy).toHaveBeenCalledWith();
    expect(frames.size).toBe(0);
  });

  it("sways out and back to the still frame, then releases the GPU", async () => {
    const { container } = await renderRevealedBackdrop();
    runFrames(3);
    const early = fake.times().at(-1) ?? 0;

    const settleFrames = runUntilSettled(container);
    await flush();

    const times = fake.times();
    const furthest = Math.max(...times);
    expect(early - SIGN_IN_SHADER_STILL_TIME).toBeLessThan(
      SIGN_IN_SWAY_REACH * 0.01,
    );
    expect(furthest).toBeGreaterThan(
      SIGN_IN_SHADER_STILL_TIME + SIGN_IN_SWAY_REACH * 0.99,
    );
    expect(times.at(-1)).toBe(SIGN_IN_SHADER_STILL_TIME);
    expect(settleFrames * FRAME_MS).toBeLessThanOrEqual(
      SIGN_IN_MOTION_LIMIT_SECONDS * 1000,
    );
    expect(backdropLayer(container).dataset.state).toBe("settled");
    expect(canvasClasses(container)).toContain("opacity-0");
    expect(fake.context.unconfigure).toHaveBeenCalledWith();
    expect(fake.device.destroy).toHaveBeenCalledOnce();
    expect(frames.size).toBe(0);
  });

  it("never plays again after settling", async () => {
    const { container } = await renderRevealedBackdrop();
    runUntilSettled(container);

    setReducedMotion(true);
    setReducedMotion(false);
    await flush();

    expect(fake.gpu.requestAdapter).toHaveBeenCalledOnce();
    expect(backdropLayer(container).dataset.state).toBe("settled");
  });

  it("caps drawing at thirty frames a second on fast displays", async () => {
    await renderRevealedBackdrop();
    const before = fake.pass.draw.mock.calls.length;

    runFrames(60, 1000 / 120);

    expect(fake.pass.draw.mock.calls.length - before).toBeLessThanOrEqual(16);
  });

  it("moves only a short step after a stalled frame", async () => {
    await renderRevealedBackdrop();
    runFrames(1, 300);

    runFrames(3, 300);

    expect((fake.times().at(-1) ?? 0) - SIGN_IN_SHADER_STILL_TIME).toBeLessThan(
      SIGN_IN_SWAY_REACH * 0.1,
    );
  });

  it("still stops within five seconds when every frame stalls", async () => {
    const { container } = await renderRevealedBackdrop();

    const stalledFrames = runUntilSettled(container, 300);
    await flush();

    expect(stalledFrames * 300).toBeLessThanOrEqual(
      SIGN_IN_MOTION_LIMIT_SECONDS * 1000 + 600,
    );
    expect(fake.times().at(-1)).toBe(SIGN_IN_SHADER_STILL_TIME);
    expect(backdropLayer(container).dataset.state).toBe("settled");
    expect(fake.device.destroy).toHaveBeenCalledWith();
  });

  it("returns to the still for good when the device is lost", async () => {
    const { container } = await renderRevealedBackdrop();

    fake.loseDevice();
    await flush();
    setReducedMotion(true);
    setReducedMotion(false);
    await flush();

    expect(backdropLayer(container).dataset.state).toBe("failed");
    expect(canvasClasses(container)).toContain("opacity-0");
    expect(frames.size).toBe(0);
    expect(fake.gpu.requestAdapter).toHaveBeenCalledOnce();
  });

  it("returns to the still when the GPU reports an error", async () => {
    const { container } = await renderRevealedBackdrop();

    const event = fake.raiseUncapturedError();
    await flush();

    expect(event.preventDefault).toHaveBeenCalledWith();
    expect(backdropLayer(container).dataset.state).toBe("failed");
    expect(fake.device.destroy).toHaveBeenCalledWith();
  });

  it("stops drawing and holds its place while the tab is hidden", async () => {
    await renderRevealedBackdrop();
    runFrames(10);
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const timeWhenHidden = fake.times().at(-1);

    expect(frames.size).toBe(0);
    clock += 60_000;

    hidden.mockReturnValue(false);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    runFrames(1);

    expect(fake.times().at(-1)).toBe(timeWhenHidden);
    expect(frames.size).toBe(1);
  });

  it("drops straight to the still and releases the GPU if reduced motion is switched on mid-sway", async () => {
    const { container } = await renderRevealedBackdrop();
    runFrames(20);

    setReducedMotion(true);
    await flush();
    setReducedMotion(false);
    await flush();

    expect(backdropLayer(container).dataset.state).toBe("still");
    expect(canvasClasses(container)).toContain("opacity-0");
    expect(fake.device.destroy).toHaveBeenCalledOnce();
    expect(frames.size).toBe(0);
    expect(fake.gpu.requestAdapter).toHaveBeenCalledOnce();
  });

  it("asks for no device when unmounted while waiting for an adapter", async () => {
    const adapterRequest = Promise.withResolvers<typeof fake.adapter | null>();
    fake.gpu.requestAdapter.mockReturnValue(adapterRequest.promise);
    const { unmount } = renderBackdrop();
    await vi.waitFor(() =>
      expect(fake.gpu.requestAdapter).toHaveBeenCalledWith(
        expect.objectContaining({ powerPreference: "low-power" }),
      ),
    );

    unmount();
    adapterRequest.resolve(fake.adapter);
    await flush();

    expect(fake.adapter.requestDevice).not.toHaveBeenCalled();
    expect(frames.size).toBe(0);
  });

  it("releases the device when unmounted while the pipeline builds", async () => {
    const pipeline = Promise.withResolvers<{
      getBindGroupLayout: () => object;
    }>();

    fake.device.createRenderPipelineAsync.mockReturnValue(pipeline.promise);
    const { unmount } = renderBackdrop();
    await vi.waitFor(() =>
      expect(fake.device.createRenderPipelineAsync).toHaveBeenCalledWith(
        expect.objectContaining({ layout: "auto" }),
      ),
    );

    unmount();
    pipeline.resolve({ getBindGroupLayout: () => ({}) });
    await flush();

    expect(fake.device.destroy).toHaveBeenCalledOnce();
    expect(fake.context.configure).not.toHaveBeenCalled();
    expect(frames.size).toBe(0);
  });

  it("reveals nothing when unmounted while the first frame is read back", async () => {
    fake.readback.held = Promise.withResolvers<undefined>();
    const onRender = vi.fn<() => void>();

    const { container, unmount } = render(
      <Profiler id="backdrop" onRender={onRender}>
        <SignInBackdrop stills={STILLS}>
          <main data-slot="auth-shell" />
        </SignInBackdrop>
      </Profiler>,
    );

    await vi.waitFor(() =>
      expect(fake.context.configure).toHaveBeenCalledWith(
        expect.objectContaining({
          device: fake.device,
          format: "bgra8unorm",
        }),
      ),
    );
    runFrames(1);
    const layer = backdropLayer(container);

    unmount();
    await flush();

    expect(layer.dataset.state).toBe("still");
    expect(fake.device.destroy).toHaveBeenCalledOnce();
    expect(fake.context.unconfigure).toHaveBeenCalledOnce();
  });

  it("creates one device and one frame loop under StrictMode", async () => {
    const { container } = render(
      <StrictMode>
        <SignInBackdrop stills={STILLS}>
          <main data-slot="auth-shell" />
        </SignInBackdrop>
      </StrictMode>,
    );

    await vi.waitFor(() =>
      expect(fake.context.configure).toHaveBeenCalledWith(
        expect.objectContaining({
          device: fake.device,
          format: "bgra8unorm",
        }),
      ),
    );
    runFrames(1);
    await flush();
    runFrames(5);

    expect(backdropLayer(container).dataset.state).toBe("animating");
    expect(fake.gpu.requestAdapter).toHaveBeenCalledOnce();
    expect(fake.adapter.requestDevice).toHaveBeenCalledOnce();
    expect(frames.size).toBe(1);
  });

  it("does not re-render React on every frame", async () => {
    const onRender = vi.fn<() => void>();
    render(
      <Profiler id="backdrop" onRender={onRender}>
        <SignInBackdrop stills={STILLS}>
          <main data-slot="auth-shell" />
        </SignInBackdrop>
      </Profiler>,
    );
    await vi.waitFor(() =>
      expect(fake.context.configure).toHaveBeenCalledWith(
        expect.objectContaining({
          device: fake.device,
          format: "bgra8unorm",
        }),
      ),
    );
    runFrames(1);
    await flush();
    const commits = onRender.mock.calls.length;

    runFrames(60);

    expect(fake.pass.draw.mock.calls.length).toBeGreaterThan(30);
    expect(onRender).toHaveBeenCalledTimes(commits);
  });

  it("releases every resource when the screen unmounts", async () => {
    const { unmount } = await renderRevealedBackdrop();

    unmount();

    expect(frames.size).toBe(0);
    expect(fake.context.unconfigure).toHaveBeenCalledWith();
    expect(fake.device.destroy).toHaveBeenCalledWith();
    expect(resizeDisconnect).toHaveBeenCalledWith();
    expect(motionListeners.size).toBe(0);
  });
});

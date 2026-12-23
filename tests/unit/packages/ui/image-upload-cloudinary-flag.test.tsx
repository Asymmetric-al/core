// @vitest-environment jsdom
// @vitest-environment-options {"resources":"usable"}

import { readFileSync } from "node:fs";
import path from "node:path";

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { ImageUpload } from "../../../../packages/ui/components/primitives/image-upload";
import { Toaster } from "../../../../packages/ui/components/shadcn/sonner";

const previousCloudinaryFlag = vi.hoisted(() => {
  const previous = process.env.NEXT_PUBLIC_CLOUDINARY_ENABLED;

  process.env.NEXT_PUBLIC_CLOUDINARY_ENABLED = "true";

  return previous;
});

const FIXTURE = readFileSync(
  path.join(process.cwd(), "tests/e2e/fixtures/test-image.png"),
);

const STORED_URL = "https://storage.example.test/profiles/avatars/photo.webp";

const CUSTODY_URL = "https://custody.example.test/media/asset-1";

type Exchange = { route: string; body: unknown };

function requestTarget(input: RequestInfo | URL): string {
  if (input instanceof Request) {
    return input.url;
  }

  return input instanceof URL ? input.href : input;
}

function serveDonorUploadRoute(exchanges: Exchange[]) {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(requestTarget(input), window.location.origin);
    const method = init?.method ?? "GET";

    exchanges.push({ route: `${method} ${url.pathname}`, body: init?.body });

    if (url.pathname === "/api/upload/image" && method === "POST") {
      return Response.json({ url: STORED_URL });
    }

    return Response.json({ error: "Not Found" }, { status: 404 });
  };
}

function giveElementsALayoutBox() {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ x: 0, y: 0, width: 400, height: 400 }),
  );
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(400);
}

async function chooseAndApplyCrop() {
  fireEvent.change(screen.getByLabelText("Upload image file"), {
    target: {
      files: [new File([FIXTURE], "photo.png", { type: "image/png" })],
    },
  });

  const dialog = await screen.findByRole(
    "dialog",
    { name: "Crop Image" },
    { timeout: 10_000 },
  );

  await within(dialog).findByTestId("cropper", {}, { timeout: 10_000 });
  fireEvent.click(screen.getByRole("button", { name: "Apply Crop" }));
}

function formField(body: unknown, name: string) {
  return body instanceof FormData ? body.get(name) : undefined;
}

function shownMessages() {
  return [...document.querySelectorAll("[data-sonner-toaster] > li")].map(
    (message) => message.textContent,
  );
}

let exchanges: Exchange[];

beforeEach(() => {
  exchanges = [];
  vi.stubGlobal("fetch", vi.fn(serveDonorUploadRoute(exchanges)));
  giveElementsALayoutBox();
});

afterEach(() => {
  cleanup();
  toast.dismiss();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

afterAll(() => {
  if (previousCloudinaryFlag === undefined) {
    delete process.env.NEXT_PUBLIC_CLOUDINARY_ENABLED;
  } else {
    process.env.NEXT_PUBLIC_CLOUDINARY_ENABLED = previousCloudinaryFlag;
  }
});

describe("ImageUpload with NEXT_PUBLIC_CLOUDINARY_ENABLED on", () => {
  it("stores a cropped image through the app's /api/upload/image route", async () => {
    const onChange = vi.fn<(url: string) => void>();

    render(
      <ImageUpload onChange={onChange} bucket="profiles" path="avatars" />,
    );
    await chooseAndApplyCrop();

    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith(STORED_URL);
    });
    expect(exchanges.map(({ route }) => route)).toEqual([
      "POST /api/upload/image",
    ]);

    const body = exchanges[0]?.body;

    expect(formField(body, "bucket")).toBe("profiles");
    expect(formField(body, "path")).toBe("avatars");
    expect(formField(body, "file")).toBeInstanceOf(Blob);
  });

  it("hands the cropped file to a supplied uploadFile and calls no route", async () => {
    const onChange = vi.fn<(url: string) => void>();

    const uploadFile = vi.fn<(file: File) => Promise<string>>(
      async () => CUSTODY_URL,
    );

    render(<ImageUpload onChange={onChange} uploadFile={uploadFile} />);
    await chooseAndApplyCrop();

    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith(CUSTODY_URL);
    });
    expect(uploadFile).toHaveBeenCalledOnce();

    const uploaded = uploadFile.mock.calls[0]?.[0];

    expect(uploaded).toBeInstanceOf(File);
    expect(uploaded?.size).toBeGreaterThan(0);
    expect(exchanges).toEqual([]);
  });

  it.each([
    { answer: "an HTML 404 page", status: 404, body: "<!DOCTYPE html>" },
    { answer: "a plain-text 413", status: 413, body: "Payload Too Large" },
    { answer: "a 200 that is not JSON", status: 200, body: "<html></html>" },
  ])("says the upload failed when the route sends $answer", async (sent) => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    const fetchMock = vi.fn(
      async () => new Response(sent.body, { status: sent.status }),
    );

    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("matchMedia", (media: string) =>
      Object.assign(new EventTarget(), {
        media,
        matches: false,
        addListener() {},
        removeListener() {},
      }),
    );

    const onChange = vi.fn<(url: string) => void>();

    render(
      <>
        <ImageUpload onChange={onChange} />
        <Toaster />
      </>,
    );
    await chooseAndApplyCrop();

    await waitFor(
      () => {
        expect(shownMessages()).toHaveLength(1);
      },
      { timeout: 10_000 },
    );
    expect(shownMessages()).toEqual(["Upload failed"]);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(onChange).not.toHaveBeenCalled();
  });
});

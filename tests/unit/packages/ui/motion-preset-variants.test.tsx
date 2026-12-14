import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MotionPreset } from "@asym/ui/components/primitives/motion-preset";
import type { MotionPresetProps } from "@asym/ui/components/primitives/motion-preset";

function hiddenStyle(props: Omit<MotionPresetProps, "children">): string {
  const markup = renderToStaticMarkup(
    <MotionPreset className="preset" inView={false} {...props}>
      Story
    </MotionPreset>,
  );

  const style = /style="([^"]*)"/u.exec(markup);

  return style?.[1] ?? "";
}

function hiddenTag(props: Omit<MotionPresetProps, "children">): string {
  const markup = renderToStaticMarkup(
    <MotionPreset inView={false} {...props}>
      Story
    </MotionPreset>,
  );

  return /^<([a-z]+)/u.exec(markup)?.[1] ?? "";
}

describe("MotionPreset hidden variant", () => {
  it("renders no hidden styles when every effect is off", () => {
    expect(hiddenStyle({})).toBe("");
    expect(
      hiddenStyle({ blur: false, slide: false, fade: false, zoom: false }),
    ).toBe("");
  });

  it("treats an empty blur radius as no blur", () => {
    expect(hiddenStyle({ blur: "" })).not.toContain("blur(");
  });

  it("blurs by ten pixels by default and by the given radius otherwise", () => {
    expect(hiddenStyle({ blur: true })).toContain("filter:blur(10px)");
    expect(hiddenStyle({ blur: "4px" })).toContain("filter:blur(4px)");
  });

  it("slides in from the left by default and from each given direction", () => {
    expect(hiddenStyle({ slide: true })).toContain("translateX(-100px)");
    expect(hiddenStyle({ slide: { direction: "up", offset: 8 } })).toContain(
      "translateY(-8px)",
    );
    expect(hiddenStyle({ slide: { direction: "down", offset: 8 } })).toContain(
      "translateY(8px)",
    );
    expect(hiddenStyle({ slide: { direction: "right" } })).toContain(
      "translateX(100px)",
    );
  });

  it("fades from zero by default and from the given opacity otherwise", () => {
    expect(hiddenStyle({ fade: true })).toContain("opacity:0");
    expect(hiddenStyle({ fade: { initialOpacity: 0.25 } })).toContain(
      "opacity:0.25",
    );
  });

  it("zooms from half size by default and from the given scale otherwise", () => {
    expect(hiddenStyle({ zoom: true })).toContain("scale(0.5)");
    expect(hiddenStyle({ zoom: { initialScale: 0.8 } })).toContain(
      "scale(0.8)",
    );
  });

  it("renders a div by default and the chosen sectioning element otherwise", () => {
    expect(hiddenTag({})).toBe("div");
    expect(hiddenTag({ component: "section" })).toBe("section");
    expect(hiddenTag({ component: "span" })).toBe("span");
  });
});

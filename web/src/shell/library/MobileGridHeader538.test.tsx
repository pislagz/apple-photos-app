import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import MobileGridHeader from "./MobileGridHeader";

// #538: blur and tint are sibling layers before the bar, never its parent or child.
describe("MobileGridHeader blur layers (#538)", () => {
  it("renders blur and tint as empty siblings before the bar", () => {
    render(
      <MobileGridHeader showSelect selectMode={false} onToggleSelect={() => {}}>
        <div data-testid="title">Library</div>
      </MobileGridHeader>,
    );
    const bar = screen.getByTestId("top-bar");
    const blur = screen.getByTestId("top-blur");
    const tint = screen.getByTestId("top-tint");
    expect(blur.nextElementSibling).toBe(tint);
    expect(tint.nextElementSibling).toBe(bar);
    expect(bar.contains(blur) || bar.contains(tint)).toBe(false);
    expect(blur.children).toHaveLength(0);
    expect(tint.children).toHaveLength(0);
  });

  it("a pushed grid has no layers (solid grouped background)", () => {
    render(
      <MobileGridHeader
        nav={{ title: "Album", backLabel: "Albums", onBack: () => {} }}
        showSelect
        selectMode={false}
        onToggleSelect={() => {}}
      />,
    );
    expect(screen.queryByTestId("top-blur")).toBeNull();
  });
});

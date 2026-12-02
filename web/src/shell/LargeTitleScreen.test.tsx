import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import LargeTitleScreen from "./LargeTitleScreen";

describe("LargeTitleScreen (#478)", () => {
  it("keeps the large title in the scroll area and shows the small bar title once scrolled", () => {
    const { container } = render(
      <LargeTitleScreen title="More">
        <p>row</p>
      </LargeTitleScreen>,
    );
    const scroll = screen.getByTestId("large-title-scroll");
    expect(scroll.querySelector("h1")).toHaveTextContent("More");
    const bar = container.querySelector(".large-title-bar");
    expect(bar).toHaveAttribute("data-collapsed", "false");
    scroll.scrollTop = 80;
    fireEvent.scroll(scroll);
    expect(bar).toHaveAttribute("data-collapsed", "true");
    scroll.scrollTop = 0;
    fireEvent.scroll(scroll);
    expect(bar).toHaveAttribute("data-collapsed", "false");
  });

  it("draws its blur on a real layer element before the title (#538)", () => {
    const { container } = render(
      <LargeTitleScreen title="More">
        <p>row</p>
      </LargeTitleScreen>,
    );
    const bar = container.querySelector(".large-title-bar");
    const bg = container.querySelector(".large-title-bar__bg");
    // A sibling right before the bar: not inside it (the bar fades with opacity), no text in it.
    expect(bg?.nextElementSibling).toBe(bar);
    expect(bar?.contains(bg)).toBe(false);
    expect(bg?.children).toHaveLength(0);
    expect(bar?.querySelector(".large-title-bar__title")).not.toBeNull();
  });
});

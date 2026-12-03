import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// #537: jsdom does not apply stylesheets, so assert the rules from source.
const css = readFileSync(join(__dirname, "shell.css"), "utf8");

function rule(selector: string): string {
  const m = css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`));
  expect(m, selector).not.toBeNull();
  return m![1];
}

describe("sidebar scrollbar edge (#537)", () => {
  it("keeps horizontal padding off the aside so the scroller spans its full width", () => {
    expect(css).not.toMatch(/\.sidebar \{[^}]*padding: 44px var\(--space-8\)/);
    expect(rule(".shell--desktop .sidebar")).toMatch(/padding: 0 0 var\(--space-12\)/);
    expect(rule(".shell--desktop.shell--sidebar-narrow .sidebar")).toMatch(/padding: 0 0 var\(--space-12\)/);
  });

  it("insets the content inside the scroller and the pinned footer instead", () => {
    expect(rule(".sidebar__scroll")).toMatch(/padding: 0 var\(--space-8\)/);
    expect(rule(".sidebar .account-menu")).toMatch(/padding: var\(--space-4\) var\(--space-8\) 0/);
  });
});

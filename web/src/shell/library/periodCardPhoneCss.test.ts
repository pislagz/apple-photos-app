import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PHONE_CARD_HEIGHT, PHONE_GAP, PHONE_MONTH_CARD_HEIGHT, PHONE_YEAR_CARD_HEIGHT, PHONE_YEARS_GAP } from "./PeriodCards";

// jsdom does no layout, so the #219 card dimensions are pinned in the source.
const css = readFileSync(resolve(process.cwd(), "src/shell/shell.css"), "utf8");

describe("iPhone period card dimensions (#219)", () => {
  it("Days 230px / 24px, Years and Months 300px / 28px", () => {
    expect(css).toMatch(/\.period-card--phone \{[^}]*height: 230px;[^}]*border-radius: var\(--radius-24\)/);
    expect(css).toMatch(/\.period-grid--months \.period-card--phone \{[^}]*height: 300px;[^}]*border-radius: var\(--radius-28\)/);
    expect(css).toMatch(/\.period-card__mosaic \{[^}]*width: 118px/);
  });

  // #531: the virtualized iPhone list lays rows out from these numbers, so
  // they must stay equal to what the CSS draws.
  it("the virtual list's fixed row heights match the CSS", () => {
    const px = (pattern: RegExp) => Number(css.match(pattern)?.[1]);
    expect(PHONE_CARD_HEIGHT).toBe(px(/\.period-card--phone \{[^}]*height: (\d+)px;/));
    expect(PHONE_YEAR_CARD_HEIGHT).toBe(px(/\.period-grid--months \.period-card--phone \{[^}]*height: (\d+)px;/));
    expect(PHONE_MONTH_CARD_HEIGHT).toBe(px(/\.period-grid--months \.period-card--phone \{[^}]*height: (\d+)px;/));
    expect(css).toMatch(/\.period-grid--phone \{[^}]*gap: var\(--space-8\);/);
    expect(css).toMatch(/\.period-grid--phone\.period-grid--months \{[^}]*gap: var\(--space-16\);/);
    expect([PHONE_GAP, PHONE_YEARS_GAP]).toEqual([8, 16]);
  });
});

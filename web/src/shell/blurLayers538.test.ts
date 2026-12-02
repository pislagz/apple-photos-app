import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// #538: a blur or scrim must be a layer BEHIND header text and buttons. jsdom
// does no layout or painting, so the rules are pinned in the CSS source.
const root = process.cwd();
const css = readFileSync(resolve(root, "src/shell/shell.css"), "utf8");
const phone = readFileSync(resolve(root, "src/shell/phone27.css"), "utf8");

function blocks(source: string) {
  return [...source.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1].trim(), body: m[2] }));
}

describe("header blur sits under the content (#538)", () => {
  it("no phone header or viewer bar container carries a backdrop-filter", () => {
    const blurred = blocks(css + phone).filter(
      (b) =>
        /(?<!-)backdrop-filter: (?!none)/.test(b.body) &&
        /(^|,|\s)\.(mobile-library__top-bar|mobile-viewer__topbar|mobile-viewer__bottombar)(\s*(,|$))/.test(
          b.selector.replace(/\.shell--mobile\s+/g, ""),
        ),
    );
    expect(blurred.map((b) => b.selector)).toEqual([]);
  });

  it("top material layers are siblings: absolute, no text, no pointer events, below the bar", () => {
    expect(css).toMatch(/\.top-blur,\s*\.top-tint \{[^}]*position: absolute;[^}]*z-index: 2;[^}]*pointer-events: none/);
    expect(css).toMatch(/\.mobile-library__top-bar \{[^}]*z-index: 3/);
    expect(css).toMatch(/\.mobile-viewer__bar-bg \{[^}]*position: absolute;[^}]*z-index: 1;[^}]*backdrop-filter[^}]*pointer-events: none/);
    expect(css).toMatch(/\.mobile-viewer__topbar \{\s*position: relative;\s*z-index: 2/);
    expect(css).not.toMatch(/\.mobile-library__top-bar-bg/);
    // No bar rule parents a layer any more.
    expect(css).not.toMatch(/\.mobile-viewer__(top|bottom)bar > \.mobile-viewer__bar-bg/);
  });

  it("the blur layer has the filter and mask and NO opacity or background of its own", () => {
    const body = blocks(css).filter((b) => b.selector === ".top-blur").map((b) => b.body).join("\n");
    expect(body).toMatch(/(?<!-)backdrop-filter: var\(--blur-(medium|material|bar)\)/);
    expect(body).toMatch(/(?<!-)mask-image: linear-gradient\(to bottom,[^;]*transparent 100%\)/);
    expect(body).not.toMatch(/opacity|background/);
    // ...and it reaches 28px below the bar.
    const shared = blocks(css).filter((b) => /\.top-blur/.test(b.selector) && /height/.test(b.body)).map((b) => b.body).join("\n");
    expect(shared).toMatch(/height: calc\(var\(--grid-top-h, \d+px\) \+ 28px\)/);
  });

  it("no bar that fades with opacity contains a backdrop-filter layer", () => {
    // An ancestor with opacity < 1 is a backdrop root: the blur inside it sees only its own box.
    expect(phone).not.toMatch(/\.large-title-bar > /);
    expect(phone).toMatch(/\.large-title-bar__bg \{[^}]*opacity: 0;/);
    expect(phone).toMatch(/\.large-title-bar__bg \{[^}]*backdrop-filter: blur\(12px\)/);
    // The phone override that used to switch the viewer layer off is gone.
    expect(phone).not.toMatch(/mobile-viewer__bottombar,\s*\.shell--mobile \.mobile-viewer__bar-bg/);
  });

  it("admin phone nav (text and buttons) carries no backdrop-filter", () => {
    const nav = blocks(phone).filter((b) => /html \.admin-nav$/.test(b.selector));
    expect(nav.map((b) => b.body).join("")).toMatch(/(?<!-)backdrop-filter: none/);
  });

  it("no pseudo-element carries a backdrop-filter, in any stylesheet", () => {
    const sheets = [css, phone, readFileSync(resolve(root, "src/admin/admin.css"), "utf8")];
    const offenders = sheets.flatMap((sheet) =>
      blocks(sheet)
        .filter((b) => /(?<!-)backdrop-filter: (?!none)/.test(b.body) && /::(before|after)/.test(b.selector))
        .map((b) => b.selector),
    );
    expect(offenders).toEqual([]);
  });

  it("tab bar and select bar blur live on real layers under their buttons", () => {
    expect(phone).toMatch(/\.tab-bar__bg \{[^}]*z-index: 0;[^}]*backdrop-filter/);
    expect(phone).toMatch(/\.mobile-library__select-bar-bg \{[^}]*z-index: 0;[^}]*backdrop-filter/);
    expect(phone).toMatch(/\.mobile-library__select-bar > :not\(\.mobile-library__select-bar-bg\) \{[^}]*z-index: 1/);
  });
});

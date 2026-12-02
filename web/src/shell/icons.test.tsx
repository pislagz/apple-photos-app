import { readdirSync, readFileSync } from "node:fs";
import { render } from "@testing-library/react";
import IconGallery from "./IconGallery";
import { ICONS, ICON_NAMES, Icon, hasFilledVariant } from "./icons";

describe("icon set", () => {
  it.each(ICON_NAMES)("%s renders an svg with a non-empty path, outline and filled", (name) => {
    for (const filled of [false, true]) {
      const { container, unmount } = render(<Icon name={name} filled={filled} />);
      const svg = container.querySelector("svg");
      expect(svg).not.toBeNull();
      expect(svg?.getAttribute("viewBox")).toBe("0 0 20 20");
      const paths = [...container.querySelectorAll("g > path")];
      expect(paths.length).toBeGreaterThan(0);
      for (const path of paths) expect(path.getAttribute("d")?.length ?? 0).toBeGreaterThan(5);
      unmount();
    }
  });

  it("keeps the Icon API: name, size, className", () => {
    const { container } = render(<Icon name="search" size={24} className="x" />);
    const svg = container.querySelector("svg");
    expect(svg?.getAttribute("width")).toBe("24");
    expect(svg?.getAttribute("class")).toBe("x");
    expect(svg?.getAttribute("aria-hidden")).toBe("true");
  });

  it("draws download as an open tray with a down arrow (#547)", () => {
    const { container } = render(<Icon name="download" size={16} />);
    const paths = [...container.querySelectorAll("path")];
    expect(paths.length).toBe(2);
    for (const path of paths) {
      expect(path.getAttribute("stroke")).toBe("currentColor");
      expect(path.getAttribute("fill")).toBe("none");
    }
    const tray = paths[0].getAttribute("d") ?? "";
    expect(tray).not.toMatch(/Z/i); // open at the top: no edge closes the gap
    expect(tray).toMatch(/a2\.5 2\.5/); // rounded corners
    expect(tray).not.toMatch(/A[\d.]+ [\d.]+ 0 1 1/); // no cloud bumps
    // The arrow head ends inside the tray, above its base (y 17.5).
    expect(paths[1].getAttribute("d")).toMatch(/v9\.4/);
  });

  it("draws copy as two documents with folded corners (#547)", () => {
    const { container } = render(<Icon name="copy" size={16} />);
    const paths = [...container.querySelectorAll("path")];
    expect(paths.length).toBe(4);
    for (const path of paths) expect(path.getAttribute("stroke")).toBe("currentColor");
  });

  it("is the only drawing of the download icon: every download button uses it (#363)", () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`],
      );
    const needle = 'name="download"';
    const out = walk("src")
      .filter((f) => f.endsWith(".tsx") && !f.endsWith(".test.tsx") && readFileSync(f, "utf8").includes(needle))
      .join("\n");
    // #507: the Mac Download control is one component; the phone has no Download.
    expect(out.split("\n").filter(Boolean).sort()).toEqual(["src/shell/export/DownloadMenu.tsx"]);
  });

  it("covers every icon name the app uses", () => {
    const used = [
      "library", "days", "albums", "people", "map", "favorite", "added", "folder", "hidden", "tray",
      "grid", "search", "download", "filter", "chevron", "sidebar", "trash", "info", "share", "aspect", "plus", "minus",
      "more", "play", "close", "livephoto", "video", "camera", "portrait", "panorama", "screenshot",
      "document", "link", "copy", "original", "slomo", "edited", "zoomIn", "zoomOut", "shared", "notInAlbum",
      "check", "warning",
    ];
    expect([...ICON_NAMES].sort()).toEqual([...used].sort());
  });

  it("has a filled variant for every icon shown in a selected sidebar row or tab", () => {
    const selectable = [
      "library", "days", "albums", "favorite", "people", "map", "added", "folder", "hidden", "tray",
      "video", "camera", "livephoto", "portrait", "panorama", "screenshot", "document", "info",
    ] as const;
    for (const name of selectable) expect(hasFilledVariant(name), name).toBe(true);
  });

  it("filled variants draw something different from the outline", () => {
    for (const name of ICON_NAMES.filter(hasFilledVariant)) {
      const def = ICONS[name] as { parts: unknown; filled: unknown };
      expect(JSON.stringify(def.filled), name).not.toBe(JSON.stringify(def.parts));
    }
  });

  it("falls back to a heavier stroke for icons without a filled variant", () => {
    const { container } = render(<Icon name="search" filled />);
    expect(container.querySelector("g > path")?.getAttribute("stroke-width")).toBe("2");
  });

  it("gallery shows each icon four times", () => {
    const { container } = render(<IconGallery />);
    expect(container.querySelectorAll("svg")).toHaveLength(ICON_NAMES.length * 4);
  });
});

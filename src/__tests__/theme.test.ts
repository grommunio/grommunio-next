import { describe, expect, it } from "vitest";
import { getContrastRatio } from "@mui/material/styles";
import createAppTheme, { DARK_PAPER, THEME_COLORS, toggledPreference } from "../theme";

describe("accent colors", () => {
  it.each(Object.keys(THEME_COLORS))("%s is readable as text in both modes", name => {
    const light = createAppTheme("light", name).palette;
    const dark = createAppTheme("dark", name).palette;
    expect(dark.background.paper).toBe(DARK_PAPER);
    expect(getContrastRatio(dark.primary.main, dark.background.paper)).toBeGreaterThanOrEqual(4.5);
    expect(getContrastRatio(dark.primary.contrastText, dark.primary.main)).toBeGreaterThanOrEqual(4.5);
    expect(getContrastRatio(light.primary.main, light.background.paper)).toBeGreaterThanOrEqual(4.5);
    expect(getContrastRatio(light.primary.contrastText, light.primary.main)).toBeGreaterThanOrEqual(3);
  });

  it("falls back to the default accent for an unknown name", () => {
    expect(createAppTheme("light", "nope").palette.primary.main).toBe(THEME_COLORS.grommunio.main);
  });
});

describe("dark mode toggle", () => {
  it("returns to the system setting instead of pinning the same mode", () => {
    expect(toggledPreference("light", "light")).toBe("dark");
    expect(toggledPreference("dark", "light")).toBe("system");
    expect(toggledPreference("dark", "dark")).toBe("light");
    expect(toggledPreference("light", "dark")).toBe("system");
  });
});

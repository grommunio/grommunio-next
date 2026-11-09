import { describe, expect, it } from "vitest";
import { getContrastRatio } from "@mui/material/styles";
import { convertCssToDarkmode, convertHtmlMailToDarkmode, darkModeBackgroundColor, darkModeTextColor, parseColor } from "../htmlUtils";
import { DARK_PAPER } from "../theme";

const convert = (html: string) => {
  const doc = document.implementation.createHTMLDocument("");
  doc.documentElement.innerHTML = html;
  convertHtmlMailToDarkmode(doc.documentElement);
  return doc;
};

const color = (el: Element | null) => (el as HTMLElement).style.getPropertyValue("color");
const background = (el: Element | null) => (el as HTMLElement).style.getPropertyValue("background-color");

describe("parseColor", () => {
  it("reads hex, functional and named colors", () => {
    expect(parseColor("#fff")).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseColor("#10203080")).toMatchObject({ r: 16, g: 32, b: 48 });
    expect(parseColor("rgb(0, 128, 255)")).toEqual({ r: 0, g: 128, b: 255, a: 1 });
    expect(parseColor("rgba(0 0 0 / 50%)")).toEqual({ r: 0, g: 0, b: 0, a: 0.5 });
    expect(parseColor("hsl(0, 100%, 50%)")).toEqual({ r: 255, g: 0, b: 0, a: 1 });
    expect(parseColor("Red")).toEqual({ r: 255, g: 0, b: 0, a: 1 });
    expect(parseColor("transparent")?.a).toBe(0);
  });

  it("rejects values that are no plain color", () => {
    expect(parseColor("inherit")).toBeNull();
    expect(parseColor("var(--x)")).toBeNull();
    expect(parseColor("#12")).toBeNull();
  });
});

describe("darkModeTextColor", () => {
  it("makes dark text readable and keeps its hue", () => {
    expect(darkModeTextColor("#000000")).toBe("#ffffff");
    const red = parseColor(darkModeTextColor("#cc0000"))!;
    expect(red.r).toBeGreaterThan(red.g);
    expect(red.g).toBe(red.b);
    expect(getContrastRatio(darkModeTextColor("#1d4b99"), DARK_PAPER)).toBeGreaterThanOrEqual(4.5);
    expect(getContrastRatio(darkModeTextColor("navy"), DARK_PAPER)).toBeGreaterThanOrEqual(4.5);
  });

  it("leaves readable and unknown colors alone", () => {
    expect(darkModeTextColor("#ffffff")).toBe("#ffffff");
    expect(darkModeTextColor("#eeeeee")).toBe("#eeeeee");
    expect(darkModeTextColor("inherit")).toBe("inherit");
  });
});

describe("darkModeBackgroundColor", () => {
  it("drops page white and dims other light backgrounds", () => {
    expect(darkModeBackgroundColor("#ffffff")).toBe("transparent");
    expect(darkModeBackgroundColor("#f4f4f4")).toBe("transparent");
    expect(getContrastRatio("#ffffff", darkModeBackgroundColor("#ffff00"))).toBeGreaterThanOrEqual(3);
    expect(getContrastRatio("#ffffff", darkModeBackgroundColor("#e0e0e0"))).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps dark backgrounds", () => {
    expect(darkModeBackgroundColor("#222")).toBe("#222");
    expect(darkModeBackgroundColor("#102040")).toBe("#102040");
  });
});

describe("convertCssToDarkmode", () => {
  it("maps text and background colors of rules", () => {
    const css = convertCssToDarkmode("p { color: #333 !important; border-color: #333; } .box{background:#fff url(red.png) no-repeat;color:black}");
    expect(css).toContain("border-color: #333");
    expect(css).not.toContain("color: #333 !important");
    expect(css).toMatch(/p \{ color: #[0-9a-f]{6} !important;/);
    expect(css).toContain("background:transparent url(red.png) no-repeat");
    expect(css).toContain("color:#ffffff");
  });
});

describe("convertHtmlMailToDarkmode", () => {
  it("removes light table cell backgrounds", () => {
    const doc = convert('<body bgcolor="#ffffff"><table><tr><td bgcolor="#ffffff" style="background-color:#fff"><p>Hello</p></td></tr></table></body>');
    const td = doc.querySelector("td")!;
    expect(td.hasAttribute("bgcolor")).toBe(false);
    expect(background(td)).toBe("transparent");
    expect(doc.body.hasAttribute("bgcolor")).toBe(false);
  });

  it("does not write a color on elements without one", () => {
    const doc = convert('<font color="red"><b>WARNING</b></font><p>Text</p>');
    expect(color(doc.querySelector("b"))).toBe("");
    expect(color(doc.querySelector("p"))).toBe("");
    expect(color(doc.body)).toBe("");
    expect(color(doc.querySelector("font"))).not.toBe("");
  });

  it("lightens dark text", () => {
    const doc = convert('<p style="color:#000000">Text</p><span style="color: rgb(0, 0, 0)">x</span>');
    expect(color(doc.querySelector("p"))).toMatch(/#ffffff|rgb\(255, 255, 255\)/);
    expect(color(doc.querySelector("span"))).toMatch(/#ffffff|rgb\(255, 255, 255\)/);
    expect(doc.querySelector("p")!.style.getPropertyPriority("color")).toBe("important");
  });

  it("keeps light text on a dark banner", () => {
    const doc = convert('<table><tr><td bgcolor="#1d4b99" style="color:#ffffff">Title</td></tr></table><div style="background-color:#222"><p style="color:#eee">x</p></div>');
    const td = doc.querySelector("td")!;
    expect(parseColor(color(td))).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    const banner = background(td) || td.getAttribute("bgcolor")!;
    expect(banner).not.toBe("transparent");
    expect(getContrastRatio("#ffffff", banner)).toBeGreaterThanOrEqual(4.5);
    expect(parseColor(background(doc.querySelector("div")))).toEqual({ r: 34, g: 34, b: 34, a: 1 });
    expect(parseColor(color(doc.querySelector("p")))).toEqual({ r: 238, g: 238, b: 238, a: 1 });
  });

  it("makes labels with their own background readable", () => {
    const doc = convert('<span style="color:#000;background-color:#ff0">Label <b>bold</b></span>');
    const span = doc.querySelector("span")!;
    expect(background(span)).not.toBe("transparent");
    expect(getContrastRatio(color(span), background(span))).toBeGreaterThanOrEqual(3);
    expect(color(doc.querySelector("b"))).toBe("");
  });

  it("converts the mail's style sheet", () => {
    const doc = convert("<head><style>p { color: #333 !important; }</style></head><body><p>x</p></body>");
    expect(doc.querySelector("style")!.textContent).not.toContain("#333");
  });
});

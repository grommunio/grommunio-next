// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2023-2024 grommunio GmbH

import { DARK_PAPER } from "./theme";

type Rgb = { r: number; g: number; b: number; a: number };

const SKIP_TAGS = new Set(["IMG", "SVG", "VIDEO", "PICTURE", "CANVAS", "HEAD", "TITLE", "BR", "HR"]);

const NAMED_COLORS: Record<string, string> = Object.fromEntries((
  "aliceblue:f0f8ff,antiquewhite:faebd7,aqua:00ffff,aquamarine:7fffd4,azure:f0ffff,beige:f5f5dc,bisque:ffe4c4,black:000000," +
  "blanchedalmond:ffebcd,blue:0000ff,blueviolet:8a2be2,brown:a52a2a,burlywood:deb887,cadetblue:5f9ea0,chartreuse:7fff00," +
  "chocolate:d2691e,coral:ff7f50,cornflowerblue:6495ed,cornsilk:fff8dc,crimson:dc143c,cyan:00ffff,darkblue:00008b,darkcyan:008b8b," +
  "darkgoldenrod:b8860b,darkgray:a9a9a9,darkgreen:006400,darkgrey:a9a9a9,darkkhaki:bdb76b,darkmagenta:8b008b,darkolivegreen:556b2f," +
  "darkorange:ff8c00,darkorchid:9932cc,darkred:8b0000,darksalmon:e9967a,darkseagreen:8fbc8f,darkslateblue:483d8b,darkslategray:2f4f4f," +
  "darkslategrey:2f4f4f,darkturquoise:00ced1,darkviolet:9400d3,deeppink:ff1493,deepskyblue:00bfff,dimgray:696969,dimgrey:696969," +
  "dodgerblue:1e90ff,firebrick:b22222,floralwhite:fffaf0,forestgreen:228b22,fuchsia:ff00ff,gainsboro:dcdcdc,ghostwhite:f8f8ff," +
  "gold:ffd700,goldenrod:daa520,gray:808080,green:008000,greenyellow:adff2f,grey:808080,honeydew:f0fff0,hotpink:ff69b4," +
  "indianred:cd5c5c,indigo:4b0082,ivory:fffff0,khaki:f0e68c,lavender:e6e6fa,lavenderblush:fff0f5,lawngreen:7cfc00,lemonchiffon:fffacd," +
  "lightblue:add8e6,lightcoral:f08080,lightcyan:e0ffff,lightgoldenrodyellow:fafad2,lightgray:d3d3d3,lightgreen:90ee90,lightgrey:d3d3d3," +
  "lightpink:ffb6c1,lightsalmon:ffa07a,lightseagreen:20b2aa,lightskyblue:87cefa,lightslategray:778899,lightslategrey:778899," +
  "lightsteelblue:b0c4de,lightyellow:ffffe0,lime:00ff00,limegreen:32cd32,linen:faf0e6,magenta:ff00ff,maroon:800000," +
  "mediumaquamarine:66cdaa,mediumblue:0000cd,mediumorchid:ba55d3,mediumpurple:9370db,mediumseagreen:3cb371,mediumslateblue:7b68ee," +
  "mediumspringgreen:00fa9a,mediumturquoise:48d1cc,mediumvioletred:c71585,midnightblue:191970,mintcream:f5fffa,mistyrose:ffe4e1," +
  "moccasin:ffe4b5,navajowhite:ffdead,navy:000080,oldlace:fdf5e6,olive:808000,olivedrab:6b8e23,orange:ffa500,orangered:ff4500," +
  "orchid:da70d6,palegoldenrod:eee8aa,palegreen:98fb98,paleturquoise:afeeee,palevioletred:db7093,papayawhip:ffefd5,peachpuff:ffdab9," +
  "peru:cd853f,pink:ffc0cb,plum:dda0dd,powderblue:b0e0e6,purple:800080,rebeccapurple:663399,red:ff0000,rosybrown:bc8f8f," +
  "royalblue:4169e1,saddlebrown:8b4513,salmon:fa8072,sandybrown:f4a460,seagreen:2e8b57,seashell:fff5ee,sienna:a0522d,silver:c0c0c0," +
  "skyblue:87ceeb,slateblue:6a5acd,slategray:708090,slategrey:708090,snow:fffafa,springgreen:00ff7f,steelblue:4682b4,tan:d2b48c," +
  "teal:008080,thistle:d8bfd8,tomato:ff6347,turquoise:40e0d0,violet:ee82ee,wheat:f5deb3,white:ffffff,whitesmoke:f5f5f5," +
  "yellow:ffff00,yellowgreen:9acd32"
).split(",").map(entry => entry.split(":") as [string, string]));

const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));

function parseHex(hex: string): Rgb | null {
  if (!/^([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(hex)) return null;
  const full = hex.length <= 4 ? hex.split("").map(c => c + c).join("") : hex;
  const part = (i: number) => parseInt(full.slice(i, i + 2), 16);
  return { r: part(0), g: part(2), b: part(4), a: full.length === 8 ? part(6) / 255 : 1 };
}

const channel = (value: string, max: number) => value.endsWith("%") ? parseFloat(value) / 100 * max : parseFloat(value);

function hslToRgb(h: number, s: number, l: number, a = 1): Rgb {
  const hue = ((h % 360) + 360) % 360 / 360;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const part = (t: number) => {
    t = (t + 1) % 1;
    const v = t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
    return Math.round(v * 255);
  };
  return { r: part(hue + 1 / 3), g: part(hue), b: part(hue - 1 / 3), a };
}

function rgbToHsl({ r, g, b }: Rgb): { h: number; s: number; l: number } {
  const [rn, gn, bn] = [r / 255, g / 255, b / 255];
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === rn ? ((gn - bn) / d) % 6 : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
  return { h: h * 60, s: clamp(s), l };
}

// Hex, rgb(), hsl() and named colors. null for anything else (inherit, var(), ...)
export function parseColor(value: string): Rgb | null {
  const text = value.trim().toLowerCase();
  if (!text) return null;
  if (text === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  if (text.startsWith("#")) return parseHex(text.slice(1));
  if (NAMED_COLORS[text]) return parseHex(NAMED_COLORS[text]);
  const fn = text.match(/^(rgba?|hsla?)\(([^)]*)\)$/);
  if (!fn) return null;
  const parts = fn[2].split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3 || parts.slice(0, 4).some(p => isNaN(parseFloat(p)))) return null;
  const a = parts[3] === undefined ? 1 : clamp(channel(parts[3], 1));
  if (fn[1].startsWith("hsl")) return hslToRgb(parseFloat(parts[0]), clamp(parseFloat(parts[1]) / 100), clamp(parseFloat(parts[2]) / 100), a);
  const rgb = parts.slice(0, 3).map(p => Math.round(clamp(channel(p, 255), 0, 255)));
  return { r: rgb[0], g: rgb[1], b: rgb[2], a };
}

function formatColor({ r, g, b, a }: Rgb): string {
  if (a < 1) return `rgba(${r}, ${g}, ${b}, ${Math.round(a * 100) / 100})`;
  return "#" + [r, g, b].map(v => v.toString(16).padStart(2, "0")).join("");
}

function luminance({ r, g, b }: Rgb): number {
  const [rl, gl, bl] = [r, g, b].map(v => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * rl + 0.7152 * gl + 0.0722 * bl;
}

function contrast(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

const PANE = parseHex(DARK_PAPER.slice(1)) as Rgb;
const WHITE: Rgb = { r: 255, g: 255, b: 255, a: 1 };
const MIN_CONTRAST = 4.5;
const BACKGROUND_LIGHTNESS = 0.25;

// Readable colors stay, the others get lighter and keep their hue
function textColor(color: Rgb, background: Rgb): Rgb {
  if (color.a === 0 || contrast(color, background) >= MIN_CONTRAST) return color;
  const { h, s, l } = rgbToHsl(color);
  // Blue needs more lightness than red or green for the same contrast
  for (let lightness = s > 0.2 ? Math.max(l, 0.72) : Math.max(l, 1 - l * 0.45); lightness < 0.95; lightness += 0.04) {
    const light = hslToRgb(h, s, lightness, color.a);
    if (contrast(light, background) >= MIN_CONTRAST) return light;
  }
  return { ...WHITE, a: color.a };
}

// null: page white, shows the pane instead. Other backgrounds are dimmed until light text is readable on them.
function backgroundColor(color: Rgb): Rgb | null {
  const { r, g, b } = color;
  const l = (Math.max(r, g, b) + Math.min(r, g, b)) / 510;
  if (l <= BACKGROUND_LIGHTNESS) return color;
  if (l > 0.93 && Math.max(r, g, b) - Math.min(r, g, b) < 30) return null;
  const factor = BACKGROUND_LIGHTNESS / l;
  return { r: Math.round(r * factor), g: Math.round(g * factor), b: Math.round(b * factor), a: color.a };
}

export function darkModeTextColor(value: string, background: string = DARK_PAPER): string {
  const color = parseColor(value);
  if (!color) return value;
  const mapped = textColor(color, parseColor(background) || PANE);
  return mapped === color ? value : formatColor(mapped);
}

export function darkModeBackgroundColor(value: string): string {
  const color = parseColor(value);
  if (!color || color.a === 0) return value;
  const mapped = backgroundColor(color);
  return mapped === color ? value : mapped ? formatColor(mapped) : "transparent";
}

const CSS_COLOR_DECLARATION = /(^|[{;\s])(color|background-color|background)(\s*:\s*)([^;{}]+)/gi;
const CSS_COLOR_TOKEN = /url\([^)]*\)|#[0-9a-f]{3,8}\b|(?:rgb|hsl)a?\([^)]*\)|[a-z]+/gi;

// Same mapping for the colors of a mail's style sheet
export function convertCssToDarkmode(css: string): string {
  return css.replace(CSS_COLOR_DECLARATION, (_match, pre: string, property: string, separator: string, value: string) => {
    const converted = property.toLowerCase() === "color" ?
      value.replace(/^\s*([^!]+?)(\s*(!important)?\s*)$/i, (_m, color: string, rest: string) => darkModeTextColor(color) + rest) :
      value.replace(CSS_COLOR_TOKEN, token => /^url\(/i.test(token) ? token : darkModeBackgroundColor(token));
    return pre + property + separator + converted;
  });
}

// bgcolor="ffffff" is accepted without the hash
const attributeColor = (value: string | null) => value && /^[0-9a-f]{6}$/i.test(value.trim()) ? "#" + value.trim() : value || "";

// Recolors a mail body for dark mode. Text is only changed where it would be
// unreadable, elements without a color of their own keep inheriting.
export function convertHtmlMailToDarkmode(htmlMail: HTMLElement): HTMLElement {
  const backgrounds = new Map<Element, Rgb>();
  const elements = [htmlMail, ...Array.from(htmlMail.querySelectorAll<HTMLElement>("*"))];
  for (const el of elements) {
    if (el.namespaceURI !== "http://www.w3.org/1999/xhtml" || SKIP_TAGS.has(el.tagName) || !el.style) continue;
    if (el.tagName === "STYLE") {
      el.textContent = convertCssToDarkmode(el.textContent || "");
      continue;
    }

    let background = (el.parentElement && backgrounds.get(el.parentElement)) || PANE;
    const ownBackground = parseColor(el.style.getPropertyValue("background-color") || attributeColor(el.getAttribute("bgcolor")));
    if (ownBackground && ownBackground.a > 0) {
      const mapped = backgroundColor(ownBackground);
      if (mapped !== ownBackground) {
        // Background images stay
        el.removeAttribute("bgcolor");
        el.style.setProperty("background-color", mapped ? formatColor(mapped) : "transparent", "important");
      }
      if (mapped) background = mapped;
    }
    backgrounds.set(el, background);

    const ownColor = parseColor(el.style.getPropertyValue("color") || attributeColor(el.getAttribute("color") || el.getAttribute("text")));
    if (ownColor) {
      const mapped = textColor(ownColor, background);
      if (mapped !== ownColor) el.style.setProperty("color", formatColor(mapped), "important");
    }
  }

  return htmlMail;
}

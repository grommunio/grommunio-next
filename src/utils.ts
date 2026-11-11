// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2020-2024 grommunio GmbH

import { rgbToHex } from "@mui/material";
import type { DateTimeTimeZone, NullableOption } from "microsoft-graph";
import { dayjs, graphDateToDate } from "./features/calendar/dates";
import { TRANSLATED_LANGUAGES } from "./i18n";

const LANGS = [
  { key: 'ar-DZ', value: 'العربية (الجزائر)' },
  { key: 'ar-SA', value: 'العربية (السعودية)' },
  { key: 'ca-ES', value: 'Català' },
  { key: 'cs-CZ', value: 'Čeština' },
  { key: 'da-DK', value: 'Dansk' },
  { key: 'de-DE', value: 'Deutsch' },
  { key: 'en-US', value: 'English' },
  { key: 'el-GR', value: 'Ελληνική' },
  { key: 'es-ES', value: 'Español' },
  { key: 'fi-FI', value: 'Suomi' },
  { key: 'fr-FR', value: 'Français' },
  { key: 'hu-HU', value: 'Magyar' },
  { key: 'is-IS', value: 'Íslenska' },
  { key: 'it-IT', value: 'Italiano' },
  { key: 'ja-JP', value: '日本語' },
  { key: 'nb-NO', value: 'Norsk (bokmål)'},
  { key: 'nl-NL', value: 'Nederlands' },
  { key: 'pl-PL', value: 'Polski' },
  { key: 'pt-BR', value: 'Português (Brasil)' },
  { key: 'pt-PT', value: 'Português (Portugal)' },
  { key: 'ru-RU', value: 'Русский' },
  { key: 'sl-SI', value: 'Slovenščina' },
  { key: 'tr-TR', value: 'Türkçe' },
  { key: 'uk-UA', value: 'Українська' },
  { key: 'zh-CN', value: '中文(简体)' },
  { key: 'zh-TW', value: '繁體中文' },
];

// Native names, so everyone finds their own language. Only languages that are actually translated
export function getLangs(translated: string[] = TRANSLATED_LANGUAGES) {
  return LANGS.filter(lang => translated.includes(lang.key));
}

// Formats in the browser's zone, format takes dayjs localized tokens like lll
export function toReadableTimeInTimezone(msDatetime?: NullableOption<DateTimeTimeZone>, dateFormat = "lll"): string {
  if (!msDatetime?.dateTime) return "";
  const date = graphDateToDate(msDatetime);
  if (isNaN(date.getTime())) return "";
  return dayjs(date).format(dateFormat);
}

export function convertToDarkModeColor(color: string) {
  if(!color.startsWith("#")) {
    color = rgbToHex(color);
  }

  // TODO: Instead of inverting the color, a proper darkmode equivalent should be calculated
  return invertColor(color);
}

export function invertColor(hex: string) {
  if (hex.indexOf('#') === 0) {
    hex = hex.slice(1);
  }
  // convert 3-digit hex to 6-digits.
  if (hex.length === 3) {
    hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
  }
  if (hex.length !== 6) {
    throw new Error('Invalid HEX color.');
  }
  // invert color components
  const r = (255 - parseInt(hex.slice(0, 2), 16)).toString(16),
    g = (255 - parseInt(hex.slice(2, 4), 16)).toString(16),
    b = (255 - parseInt(hex.slice(4, 6), 16)).toString(16);
  // pad each with zeros and return
  return '#' + padZero(r) + padZero(g) + padZero(b);
}

function padZero(str: string, len=2) {
  const zeros = new Array(len).join('0');
  return (zeros + str).slice(-len);
}

export const fileToBase64 = (file: File): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.readAsDataURL(file);
  reader.onload = () => resolve(reader.result as string);
  reader.onerror = reject;
});

export const readableBytesFormat = (bytes: number) => {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let result = bytes;
  let unit = 0;
  while(result >= 1024 && unit < units.length - 1) {
    result /= 1024;
    unit++;
  }
  return (unit === 0 ? result : result.toFixed(1)) + " " + units[unit];
}

export function initialsOf(name?: string | null): string {
  const words = (name || "").replace(/[<>()"]/g, "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

const AVATAR_COLORS = ["#7b61ff", "#0078d4", "#038387", "#498205", "#ca5010", "#c239b3", "#8e562e", "#5c2e91", "#e3008c", "#004e8c", "#10893e", "#d13438"];

export function avatarColor(key?: string | null): string {
  const s = (key || "").toLowerCase();
  let hash = 0;
  for (let i = 0; i < s.length; i++) hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

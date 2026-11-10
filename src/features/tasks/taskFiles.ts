// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

const UNITS = ["byte", "kilobyte", "megabyte", "gigabyte"];

export function formatFileSize(size: number | undefined, locale?: string): string {
  if (!size || size < 0) return "";
  const unit = Math.min(UNITS.length - 1, Math.floor(Math.log(size) / Math.log(1024)));
  const value = size / 1024 ** unit;
  return new Intl.NumberFormat(locale, { style: "unit", unit: UNITS[unit], unitDisplay: "short", maximumFractionDigits: value < 10 && unit > 0 ? 1 : 0 }).format(value);
}

// Links come from other apps, only web addresses are opened
export function safeWebUrl(url?: string | null): string | undefined {
  if (!url) return undefined;
  try {
    return ["http:", "https:"].includes(new URL(url).protocol) ? url : undefined;
  } catch {
    return undefined;
  }
}

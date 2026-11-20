// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2020-2023 grommunio GmbH

export const DRAWER_WIDTH = 260;
export const TINYMCE_SCRIPT_SRC = import.meta.env.BASE_URL + "tinymce/tinymce.min.js";

// Dynamic translation keys, picked up by scripts/extractTranslations.py:
// t("Don't remind me")
// t("At time of event")
// t("5 minutes")
// t("15 minutes")
// t("30 minutes")
// t("1 hour")
// t("2 hours")
// t("12 hours")
// t("1 day")
// t("1 week")
// t("Free")
// t("Working elsewhere")
// t("Tentatively")
// t("Busy")
// t("Away")
export const REMINDER_OPTIONS = [
  { label: "Don't remind me", value: -1 },
  { label: "At time of event", value: 0 },
  { label: "5 minutes", value: 5 },
  { label: "10 minutes", value: 10 },
  { label: "15 minutes", value: 15 },
  { label: "30 minutes", value: 30 },
  { label: "1 hour", value: 60 },
  { label: "2 hours", value: 120 },
  { label: "12 hours", value: 720 },
  { label: "1 day", value: 1440 },
  { label: "2 days", value: 2880 },
  { label: "1 week", value: 10080 },
  { label: "2 weeks", value: 20160 },
];

export const FREEBUSY_TYPES = [
  { label: "Free", value: "free" },
  { label: "Working elsewhere", value: "workingElsewhere" },
  { label: "Tentatively", value: "tentative" },
  { label: "Busy", value: "busy" },
  { label: "Away", value: "oof" },
];

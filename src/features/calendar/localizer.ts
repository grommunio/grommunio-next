// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { dayjsLocalizer } from "react-big-calendar";
import { dayjs } from "./dates";
import type { CalendarPrefs } from "./types";

// rbc switches to dayjs.tz once the timezone plugin is loaded. Without a default zone that
// yields fixed-offset dates, which shifts merge() by the UTC offset and breaks startOf() around DST.
const plainDayjs = Object.assign((...args: Parameters<typeof dayjs>) => dayjs(...args), dayjs, { tz: undefined });

export function createLocalizer(weekStartsOn: CalendarPrefs["weekStartsOn"]) {
  const l = dayjsLocalizer(plainDayjs);
  // Week start comes from the preference, not the locale
  l.startOfWeek = () => weekStartsOn;
  // The stock month grid forces Monday in leap years
  l.firstVisibleDay = (d: Date) => dayjs(d).startOf("month").startOf("week").toDate();
  l.lastVisibleDay = (d: Date) => dayjs(d).endOf("month").endOf("week").toDate();
  l.visibleDays = (d: Date) => {
    const days: Date[] = [];
    const last = dayjs(d).endOf("month").endOf("week");
    for (let day = dayjs(d).startOf("month").startOf("week"); !day.isAfter(last); day = day.add(1, "day")) days.push(day.toDate());
    return days;
  };
  return l;
}

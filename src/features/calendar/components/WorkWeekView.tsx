// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { DateLocalizer, Navigate, NavigateAction, TitleOptions } from "react-big-calendar";
import TimeGrid from "react-big-calendar/lib/TimeGrid";
import { dayjs, workWeekRange } from "../dates";

type WorkWeekViewProps = {
  date: Date;
  localizer: DateLocalizer;
  min?: Date;
  max?: Date;
  scrollToTime?: Date;
  enableAutoScroll?: boolean;
};

// The stock work week is fixed to Monday to Friday, this one follows the configured work days
export function makeWorkWeekView(workDays: number[], weekStartsOn: number) {
  const range = (date: Date) => workWeekRange(date, weekStartsOn, workDays);

  const WorkWeekView = ({ date, localizer, min, max, scrollToTime, enableAutoScroll = true, ...props }: WorkWeekViewProps) => (
    <TimeGrid
      {...props}
      range={range(date)}
      eventOffset={15}
      localizer={localizer}
      min={min || localizer.startOf(new Date(), "day")}
      max={max || localizer.endOf(new Date(), "day")}
      scrollToTime={scrollToTime || localizer.startOf(new Date(), "day")}
      enableAutoScroll={enableAutoScroll}
    />
  );

  WorkWeekView.range = range;
  WorkWeekView.navigate = (date: Date, action: NavigateAction, { localizer }: { localizer: DateLocalizer }) => {
    if (action === Navigate.PREVIOUS) return localizer.add(date, -1, "week");
    if (action === Navigate.NEXT) return localizer.add(date, 1, "week");
    return date;
  };
  WorkWeekView.title = (date: Date, { localizer }: TitleOptions): string => {
    const days = range(date);
    return localizer.format({ start: days[0], end: days[days.length - 1] }, "dayRangeHeaderFormat");
  };
  return WorkWeekView;
}

// Day view over several days, starting on the selected one
export function makeDaysView(count: number) {
  const range = (date: Date) => Array.from({ length: count }, (_, i) => dayjs(date).startOf("day").add(i, "day").toDate());

  const DaysView = ({ date, localizer, min, max, scrollToTime, enableAutoScroll = true, ...props }: WorkWeekViewProps) => (
    <TimeGrid
      {...props}
      range={range(date)}
      eventOffset={15}
      localizer={localizer}
      min={min || localizer.startOf(new Date(), "day")}
      max={max || localizer.endOf(new Date(), "day")}
      scrollToTime={scrollToTime || localizer.startOf(new Date(), "day")}
      enableAutoScroll={enableAutoScroll}
    />
  );

  DaysView.range = range;
  DaysView.navigate = (date: Date, action: NavigateAction, { localizer }: { localizer: DateLocalizer }) => {
    if (action === Navigate.PREVIOUS) return localizer.add(date, -count, "day");
    if (action === Navigate.NEXT) return localizer.add(date, count, "day");
    return date;
  };
  DaysView.title = (date: Date, { localizer }: TitleOptions): string => {
    const days = range(date);
    return localizer.format({ start: days[0], end: days[days.length - 1] }, "dayRangeHeaderFormat");
  };
  return DaysView;
}

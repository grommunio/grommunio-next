// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { DateLocalizer, Navigate, NavigateAction, TitleOptions } from "react-big-calendar";
import TimeGrid from "react-big-calendar/lib/TimeGrid";
import { workWeekRange } from "../dates";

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

import { describe, expect, it } from "vitest";
import type { Reminder } from "microsoft-graph";
import { dueReminders, isCurrent, nextFireTime, reminderKey, startsIn } from "../layout/reminders";

const utc = (iso: string) => ({ dateTime: iso, timeZone: "UTC" });
const now = Date.UTC(2026, 2, 2, 10, 0);

const reminder = (id: string, fire: string, start: string, end: string): Reminder => ({
  eventId: id, eventSubject: id, reminderFireTime: utc(fire), eventStartTime: utc(start), eventEndTime: utc(end),
});

const standup = reminder("standup", "2026-03-02T09:45:00", "2026-03-02T10:00:00", "2026-03-02T10:30:00");
const lunch = reminder("lunch", "2026-03-02T11:45:00", "2026-03-02T12:00:00", "2026-03-02T13:00:00");
const review = reminder("review", "2026-03-02T09:55:00", "2026-03-02T10:10:00", "2026-03-02T11:00:00");
const yesterday = reminder("old", "2026-03-01T08:45:00", "2026-03-01T09:00:00", "2026-03-01T10:00:00");

describe("reminders", () => {
  it("lists what has fired, the earliest event first", () => {
    expect(dueReminders([review, lunch, standup, yesterday], now).map(r => r.eventId)).toEqual(["old", "standup", "review"]);
  });

  it("finds when the next reminder fires", () => {
    expect(nextFireTime([standup, lunch], now)).toBe(Date.UTC(2026, 2, 2, 11, 45));
    expect(nextFireTime([standup], now)).toBeUndefined();
  });

  it("only interrupts for events that are not over", () => {
    expect(isCurrent(standup, now)).toBe(true);
    expect(isCurrent(yesterday, now)).toBe(false);
  });

  it("tells how far away the event is", () => {
    expect(startsIn(review, now)).toEqual({ key: "minutes", count: 10 });
    expect(startsIn(lunch, now)).toEqual({ key: "hours", count: 2 });
    expect(startsIn(standup, now)).toEqual({ key: "now" });
    expect(startsIn(yesterday, now)).toEqual({ key: "overdue" });
  });

  it("tells a snoozed reminder from the original", () => {
    expect(reminderKey(standup)).not.toBe(reminderKey({ ...standup, reminderFireTime: utc("2026-03-02T10:05:00") }));
  });
});

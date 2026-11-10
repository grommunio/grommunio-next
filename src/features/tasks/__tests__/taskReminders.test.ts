import { describe, expect, it } from "vitest";
import { dueTaskReminders, reminderValue } from "../taskReminders";
import { formatFileSize, safeWebUrl } from "../taskFiles";

const at = (iso: string) => ({ dateTime: iso, timeZone: "UTC" });
const now = Date.UTC(2024, 4, 1, 12, 0, 0);
const since = now - 24 * 60 * 60 * 1000;

describe("dueTaskReminders", () => {
  it("returns the open tasks whose reminder has fired, the oldest first", () => {
    const due = dueTaskReminders({
      A: [
        { id: "late", isReminderOn: true, reminderDateTime: at("2024-05-01T11:00:00") },
        { id: "future", isReminderOn: true, reminderDateTime: at("2024-05-01T12:30:00") },
        { id: "off", isReminderOn: false, reminderDateTime: at("2024-05-01T10:00:00") },
      ],
      B: [
        { id: "early", isReminderOn: true, reminderDateTime: at("2024-05-01T09:00:00") },
        { id: "done", status: "completed", isReminderOn: true, reminderDateTime: at("2024-05-01T09:00:00") },
        { id: "stale", isReminderOn: true, reminderDateTime: at("2024-04-20T09:00:00") },
        { id: "unset", isReminderOn: true },
      ],
    }, now, since);
    expect(due.map(r => [r.listId, r.task.id])).toEqual([["B", "early"], ["A", "late"]]);
  });

  it("writes reminder times as UTC", () => {
    expect(reminderValue(new Date(now))).toEqual({ dateTime: "2024-05-01T12:00:00", timeZone: "UTC" });
  });
});

describe("task files", () => {
  it("formats sizes in a fitting unit", () => {
    expect(formatFileSize(512, "en")).toBe("512 byte");
    expect(formatFileSize(1536, "en")).toBe("1.5 kB");
    expect(formatFileSize(5 * 1024 * 1024, "en")).toBe("5 MB");
    expect(formatFileSize(undefined, "en")).toBe("");
  });

  it("only opens web links", () => {
    expect(safeWebUrl("https://outlook.live.com/mail/0/id/1")).toBe("https://outlook.live.com/mail/0/id/1");
    expect(safeWebUrl("javascript:alert(1)")).toBeUndefined();
    expect(safeWebUrl("not a url")).toBeUndefined();
    expect(safeWebUrl(null)).toBeUndefined();
  });
});

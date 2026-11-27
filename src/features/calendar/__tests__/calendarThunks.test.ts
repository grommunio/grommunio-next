import { beforeEach, describe, expect, it, vi } from "vitest";
import { combineReducers, configureStore } from "@reduxjs/toolkit";
import calendarReducer, { addSharedCalendar, ALREADY_OPEN, createEvent, deleteEvent, deleteFollowing, importEvents, loadEvents, moveToCalendar, respondToEvent, splitSeries, updateEvent } from "../calendarSlice";
import alertsReducer from "../../alerts/alertsSlice";
import * as calendarApi from "../../../api/calendar";
import { EventReponseType } from "../../../types/calendar";

vi.mock("../../../api/calendar", () => ({
  postEvent: vi.fn(),
  postEvents: vi.fn(),
  patchEvent: vi.fn(),
  addEventFileAttachment: vi.fn(),
  copyFileAttachment: vi.fn(),
  eventAttachments: vi.fn(),
  getEventAttachmentContent: vi.fn(),
  deleteEventAttachment: vi.fn(),
  deleteEvent: vi.fn(),
  cancelEvent: vi.fn(),
  respondToEvent: vi.fn(),
  getSharedCalendar: vi.fn(),
  getCalendarView: vi.fn(),
  getEvent: vi.fn(),
}));

const api = vi.mocked(calendarApi);

function makeStore() {
  return configureStore({
    reducer: combineReducers({ calendar: calendarReducer, alerts: alertsReducer }),
    middleware: getDefault => getDefault({ serializableCheck: false }),
  });
}

const file = (name: string) => new File(["x"], name);
const week = { start: "2024-09-09T00:00:00.000Z", end: "2024-09-16T00:00:00.000Z" };

describe("calendar thunks", () => {
  beforeEach(() => vi.clearAllMocks());

  it("keeps a created event when an attachment fails and reports the failed file", async () => {
    const store = makeStore();
    api.getCalendarView.mockResolvedValue([]);
    await store.dispatch(loadEvents({ ...week, calendarIds: ["cal"] }) as any);
    api.postEvent.mockResolvedValue({ id: "e1", subject: "Meeting" });
    api.addEventFileAttachment.mockImplementation(async (_id, f) => {
      if (f.name === "big.bin") throw new Error("too large");
      return { name: f.name };
    });
    const result = await store.dispatch(createEvent({ event: { subject: "Meeting" }, calendarId: "cal", files: [file("a.txt"), file("big.bin")] }) as any);
    expect(createEvent.fulfilled.match(result)).toBe(true);
    expect(result.payload.failed).toEqual([{ index: 1, name: "big.bin", error: "too large" }]);
    expect(store.getState().calendar.events.cal.map(e => e.id)).toEqual(["e1"]);
    expect(store.getState().alerts.stack.at(-1)).toMatchObject({ severity: "warning", params: { files: "big.bin" } });
  });

  it("adds the attendees after the attachments so the invitation carries them", async () => {
    const store = makeStore();
    const attendees = [{ emailAddress: { address: "bob@example.com" } }];
    const order: string[] = [];
    api.postEvent.mockImplementation(async () => { order.push("post"); return { id: "e1" }; });
    api.addEventFileAttachment.mockImplementation(async () => { order.push("upload"); return {}; });
    api.patchEvent.mockImplementation(async event => { order.push("patch"); return event; });
    const result = await store.dispatch(createEvent({ event: { subject: "Meeting", attendees }, files: [file("a.txt")] }) as any);
    expect(order).toEqual(["post", "upload", "patch"]);
    expect(api.postEvent.mock.calls[0][0]).toEqual({ subject: "Meeting", attendees: [] });
    expect(api.patchEvent.mock.calls[0][0]).toEqual({ id: "e1", attendees });
    expect(result.payload.attendeesPending).toBeUndefined();
    expect(store.getState().alerts.stack.at(-1)).toMatchObject({ message: "Invitation sent" });
  });

  it("holds the attendees back when an attachment fails", async () => {
    const store = makeStore();
    api.postEvent.mockResolvedValue({ id: "e1" });
    api.addEventFileAttachment.mockRejectedValue(new Error("too large"));
    const event = { subject: "Meeting", attendees: [{ emailAddress: { address: "bob@example.com" } }] };
    const result = await store.dispatch(createEvent({ event, files: [file("big.bin")] }) as any);
    expect(result.payload).toMatchObject({ attendeesPending: true, failed: [{ name: "big.bin" }] });
    expect(api.patchEvent).not.toHaveBeenCalled();
  });

  it("invites directly when there is nothing to upload", async () => {
    const store = makeStore();
    api.postEvent.mockResolvedValue({ id: "e1" });
    const event = { subject: "Meeting", attendees: [{ emailAddress: { address: "bob@example.com" } }] };
    await store.dispatch(createEvent({ event }) as any);
    expect(api.postEvent.mock.calls[0][0]).toEqual(event);
    expect(api.patchEvent).not.toHaveBeenCalled();
  });

  it("sends changed attendees of a saved event after its new files", async () => {
    const store = makeStore();
    const attendees = [{ emailAddress: { address: "bob@example.com" } }];
    api.patchEvent.mockImplementation(async event => event);
    api.addEventFileAttachment.mockResolvedValue({});
    await store.dispatch(updateEvent({ event: { id: "e1", subject: "x", attendees }, files: [file("a.txt")] }) as any);
    expect(api.patchEvent.mock.calls.map(call => call[0])).toEqual([{ id: "e1", subject: "x" }, { id: "e1", attendees }]);
    vi.clearAllMocks();
    api.patchEvent.mockImplementation(async event => event);
    await store.dispatch(updateEvent({ event: { id: "e1", attendees }, files: [file("a.txt")] }) as any);
    expect(api.patchEvent.mock.calls.map(call => call[0])).toEqual([{ id: "e1", attendees }]);
  });

  it("sends the browser time zone with POST and PATCH", async () => {
    const store = makeStore();
    api.postEvent.mockResolvedValue({ id: "e1" });
    api.patchEvent.mockResolvedValue({ id: "e1" });
    await store.dispatch(createEvent({ event: {} }) as any);
    await store.dispatch(updateEvent({ event: { id: "e1", subject: "x" } }) as any);
    expect(api.postEvent.mock.calls[0][2]).toEqual(expect.any(String));
    expect(api.patchEvent.mock.calls[0][1]).toEqual(expect.any(String));
  });

  it("only uploads files when retrying with an unchanged event", async () => {
    const store = makeStore();
    api.addEventFileAttachment.mockResolvedValue({});
    const result = await store.dispatch(updateEvent({ event: { id: "e1" }, files: [file("a.txt")] }) as any);
    expect(updateEvent.fulfilled.match(result)).toBe(true);
    expect(api.patchEvent).not.toHaveBeenCalled();
    expect(api.addEventFileAttachment).toHaveBeenCalledWith("e1", expect.any(File));
  });

  it("declines with a response when an attendee deletes a meeting", async () => {
    const store = makeStore();
    api.respondToEvent.mockResolvedValue();
    api.deleteEvent.mockRejectedValue(new Error("gone"));
    const result = await store.dispatch(deleteEvent({ id: "e1", mode: "decline", comment: "Sorry" }) as any);
    expect(deleteEvent.fulfilled.match(result)).toBe(true);
    expect(api.respondToEvent).toHaveBeenCalledWith("e1", EventReponseType.decline, { comment: "Sorry", sendResponse: true });
    expect(api.cancelEvent).not.toHaveBeenCalled();
  });

  it("deletes without notice in delete mode", async () => {
    const store = makeStore();
    api.deleteEvent.mockResolvedValue();
    await store.dispatch(deleteEvent({ id: "e1", mode: "delete" }) as any);
    expect(api.deleteEvent).toHaveBeenCalledWith("e1");
    expect(api.respondToEvent).not.toHaveBeenCalled();
  });

  it("rejects an already open shared calendar with a known value", async () => {
    const store = makeStore();
    api.getSharedCalendar.mockResolvedValue({});
    await store.dispatch(addSharedCalendar({ address: "bob@example.com" }) as any);
    const again = await store.dispatch(addSharedCalendar({ address: "Bob@example.com" }) as any);
    expect(again.payload).toBe(ALREADY_OPEN);
  });

  it("leaves the message of a shared calendar that cannot be opened to the dialog", async () => {
    const store = makeStore();
    api.getSharedCalendar.mockRejectedValue(new Error("Access denied"));
    const result = await store.dispatch(addSharedCalendar({ address: "bob@example.com" }) as any);
    expect(result.payload).toBe("Access denied");
    expect(store.getState().alerts.stack).toEqual([]);
  });

  it("sends a proposed time with the response", async () => {
    const store = makeStore();
    api.respondToEvent.mockResolvedValue();
    const proposedNewTime = { start: { dateTime: "2026-11-30T10:00:00", timeZone: "Europe/Berlin" }, end: { dateTime: "2026-11-30T11:00:00", timeZone: "Europe/Berlin" } };
    await store.dispatch(respondToEvent({ id: "e1", response: EventReponseType.tentatively, proposedNewTime }) as any);
    expect(api.respondToEvent).toHaveBeenCalledWith("e1", EventReponseType.tentatively, { comment: undefined, sendResponse: undefined, proposedNewTime });
    expect(store.getState().alerts.stack.at(-1)).toMatchObject({ message: "New time proposed" });
  });

  describe("moving to another calendar", () => {
    const move = { id: "e1", calendarId: "other", event: { subject: "Dentist", location: null } };
    const loaded = async () => {
      const store = makeStore();
      api.getCalendarView.mockImplementation(async id => id === "cal" ? [{ id: "e1", subject: "Dentist" }] : []);
      await store.dispatch(loadEvents({ ...week, calendarIds: ["cal", "other"] }) as any);
      return store;
    };

    it("creates the event with its files in the other calendar and removes the original", async () => {
      const store = await loaded();
      const order: string[] = [];
      api.eventAttachments.mockResolvedValue([{ id: "a1", name: "keep.txt" }, { id: "a2", name: "gone.txt" }]);
      api.getEventAttachmentContent.mockImplementation(async (_id, attachmentId) => ({ id: attachmentId, name: "keep.txt", contentBytes: "eA==" }));
      api.postEvent.mockImplementation(async () => { order.push("post"); return { id: "e2", subject: "Dentist" }; });
      api.copyFileAttachment.mockImplementation(async () => { order.push("copy"); return {}; });
      api.addEventFileAttachment.mockImplementation(async () => { order.push("upload"); return {}; });
      api.deleteEvent.mockImplementation(async () => { order.push("delete"); });
      const result = await store.dispatch(moveToCalendar({ ...move, files: [file("new.txt")], skipAttachments: ["a2"] }) as any);
      expect(moveToCalendar.fulfilled.match(result)).toBe(true);
      expect(order).toEqual(["post", "copy", "upload", "delete"]);
      expect(api.postEvent.mock.calls[0].slice(0, 2)).toEqual([{ subject: "Dentist" }, "other"]);
      expect(api.getEventAttachmentContent).toHaveBeenCalledTimes(1);
      expect(api.copyFileAttachment).toHaveBeenCalledWith("e2", expect.objectContaining({ id: "a1" }));
      expect(api.deleteEvent).toHaveBeenCalledWith("e1");
      expect(store.getState().calendar.events.cal).toEqual([]);
      expect(store.getState().calendar.events.other.map(e => e.id)).toEqual(["e2"]);
      expect(store.getState().alerts.stack.at(-1)).toMatchObject({ message: "Event moved", severity: "success" });
    });

    it("leaves everything alone when an attachment is not a file", async () => {
      const store = await loaded();
      api.eventAttachments.mockResolvedValue([{ id: "a1", name: "Mail" }]);
      api.getEventAttachmentContent.mockResolvedValue({ id: "a1", name: "Mail" });
      const result = await store.dispatch(moveToCalendar(move) as any);
      expect(moveToCalendar.rejected.match(result)).toBe(true);
      expect(api.postEvent).not.toHaveBeenCalled();
      expect(api.deleteEvent).not.toHaveBeenCalled();
      expect(store.getState().calendar.events.cal.map(e => e.id)).toEqual(["e1"]);
    });

    it("takes the copy back when it cannot be completed", async () => {
      const store = await loaded();
      api.eventAttachments.mockResolvedValue([{ id: "a1", name: "keep.txt" }]);
      api.getEventAttachmentContent.mockResolvedValue({ id: "a1", name: "keep.txt", contentBytes: "eA==" });
      api.postEvent.mockResolvedValue({ id: "e2" });
      api.copyFileAttachment.mockRejectedValue(new Error("too large"));
      api.deleteEvent.mockResolvedValue();
      const result = await store.dispatch(moveToCalendar(move) as any);
      expect(moveToCalendar.rejected.match(result)).toBe(true);
      expect(api.deleteEvent.mock.calls).toEqual([["e2"]]);
      expect(store.getState().calendar.events.cal.map(e => e.id)).toEqual(["e1"]);
      expect(store.getState().alerts.stack.at(-1)).toMatchObject({ message: "too large", severity: "error" });
    });
  });

  describe("this and all following events", () => {
    const recurrence = { pattern: { type: "daily" as const, interval: 1 }, range: { type: "noEnd" as const, startDate: "2026-11-02" } };
    const cut = { occurrenceId: "o5", masterId: "m1" };
    const series = (occurrenceDay: string, master = {}) => api.getEvent.mockImplementation(async id => id === "m1" ?
      { id: "m1", recurrence, ...master } :
      { id: "o5", start: { dateTime: `${occurrenceDay}T10:00:00`, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone } });
    const shortened = { id: "m1", recurrence: { pattern: recurrence.pattern, range: { type: "endDate", startDate: "2026-11-02", endDate: "2026-11-05" } } };
    beforeEach(() => api.eventAttachments.mockResolvedValue([]));

    it("ends the old series and starts a new one with the changes", async () => {
      const store = makeStore();
      series("2026-11-06");
      api.patchEvent.mockImplementation(async event => event);
      api.postEvent.mockResolvedValue({ id: "n1", subject: "Changed" });
      const result = await store.dispatch(splitSeries({ ...cut, event: { subject: "Changed" }, calendarId: "cal" }) as any);
      expect(splitSeries.fulfilled.match(result)).toBe(true);
      expect(api.patchEvent.mock.calls.map(c => c[0])).toEqual([shortened]);
      expect(api.postEvent.mock.calls[0].slice(0, 2)).toEqual([{ subject: "Changed" }, "cal"]);
      expect(result.payload.event.id).toBe("n1");
    });

    it("restores the old series when the new one cannot be created", async () => {
      const store = makeStore();
      series("2026-11-06");
      api.patchEvent.mockImplementation(async event => event);
      api.postEvent.mockRejectedValue(new Error("quota"));
      const result = await store.dispatch(splitSeries({ ...cut, event: { subject: "Changed" } }) as any);
      expect(splitSeries.rejected.match(result)).toBe(true);
      expect(api.patchEvent.mock.calls.map(c => c[0])).toEqual([shortened, { id: "m1", recurrence }]);
    });

    it("changes the whole series from its first event on", async () => {
      const store = makeStore();
      series("2026-11-02");
      api.patchEvent.mockImplementation(async event => event);
      await store.dispatch(splitSeries({ ...cut, event: { subject: "Changed" } }) as any);
      expect(api.postEvent).not.toHaveBeenCalled();
      expect(api.patchEvent.mock.calls.map(c => c[0])).toEqual([{ id: "m1", subject: "Changed" }]);
    });

    it("takes the files of the old series along, except the removed ones", async () => {
      const store = makeStore();
      series("2026-11-06");
      const order: string[] = [];
      api.eventAttachments.mockResolvedValue([{ id: "a1", name: "agenda.pdf" }, { id: "a2", name: "gone.txt" }]);
      api.getEventAttachmentContent.mockImplementation(async (_id, attachmentId) => ({ id: attachmentId, name: "agenda.pdf", contentBytes: "eA==" }));
      api.patchEvent.mockImplementation(async event => { order.push(event.attendees ? "attendees" : "patch"); return event; });
      api.postEvent.mockImplementation(async () => { order.push("post"); return { id: "n1" }; });
      api.copyFileAttachment.mockImplementation(async () => { order.push("copy"); return {}; });
      const attendees = [{ emailAddress: { address: "bob@example.com" } }];
      const result = await store.dispatch(splitSeries({ ...cut, event: { subject: "Changed", attendees }, skipAttachments: ["a2"] }) as any);
      expect(splitSeries.fulfilled.match(result)).toBe(true);
      expect(api.eventAttachments).toHaveBeenCalledWith({ id: "m1" });
      expect(api.getEventAttachmentContent.mock.calls).toEqual([["m1", "a1"]]);
      expect(api.copyFileAttachment).toHaveBeenCalledWith("n1", expect.objectContaining({ id: "a1" }));
      expect(api.postEvent.mock.calls[0][0]).toEqual({ subject: "Changed", attendees: [] });
      expect(order).toEqual(["patch", "post", "copy", "attendees"]);
    });

    it("keeps the old series whole when a file cannot be copied", async () => {
      const store = makeStore();
      series("2026-11-06");
      api.eventAttachments.mockResolvedValue([{ id: "a1", name: "agenda.pdf" }]);
      api.getEventAttachmentContent.mockResolvedValue({ id: "a1", name: "agenda.pdf", contentBytes: "eA==" });
      api.patchEvent.mockImplementation(async event => event);
      api.postEvent.mockResolvedValue({ id: "n1" });
      api.copyFileAttachment.mockRejectedValue(new Error("too large"));
      api.deleteEvent.mockResolvedValue();
      const result = await store.dispatch(splitSeries({ ...cut, event: { subject: "Changed" } }) as any);
      expect(splitSeries.rejected.match(result)).toBe(true);
      expect(api.deleteEvent.mock.calls).toEqual([["n1"]]);
      expect(api.patchEvent.mock.calls.map(c => c[0])).toEqual([shortened, { id: "m1", recurrence }]);
      expect(store.getState().alerts.stack.at(-1)).toMatchObject({ message: "too large", severity: "error" });
    });

    it("does not split a series with an attachment that is not a file", async () => {
      const store = makeStore();
      series("2026-11-06");
      api.eventAttachments.mockResolvedValue([{ id: "a1", name: "Mail" }]);
      api.getEventAttachmentContent.mockResolvedValue({ id: "a1", name: "Mail" });
      const result = await store.dispatch(splitSeries({ ...cut, event: { subject: "Changed" } }) as any);
      expect(splitSeries.rejected.match(result)).toBe(true);
      expect(api.patchEvent).not.toHaveBeenCalled();
      expect(api.postEvent).not.toHaveBeenCalled();
    });

    it("removes files from the series itself when the split takes all of it", async () => {
      const store = makeStore();
      series("2026-11-02");
      api.patchEvent.mockImplementation(async event => event);
      api.deleteEventAttachment.mockResolvedValue();
      await store.dispatch(splitSeries({ ...cut, event: { subject: "Changed" }, skipAttachments: ["a2"] }) as any);
      expect(api.deleteEventAttachment.mock.calls).toEqual([["m1", "a2"]]);
      expect(api.copyFileAttachment).not.toHaveBeenCalled();
    });

    it("deletes the rest of a series by ending it early", async () => {
      const store = makeStore();
      series("2026-11-06");
      api.patchEvent.mockImplementation(async event => event);
      const result = await store.dispatch(deleteFollowing(cut) as any);
      expect(result.payload).toBe("m1");
      expect(api.patchEvent.mock.calls.map(c => c[0])).toEqual([shortened]);
      expect(api.deleteEvent).not.toHaveBeenCalled();
    });

    it("removes or cancels the series when nothing is left of it", async () => {
      const store = makeStore();
      series("2026-11-02");
      await store.dispatch(deleteFollowing(cut) as any);
      expect(api.deleteEvent).toHaveBeenCalledWith("m1");
      series("2026-11-02", { attendees: [{ emailAddress: { address: "bob@example.com" } }] });
      await store.dispatch(deleteFollowing(cut) as any);
      expect(api.cancelEvent).toHaveBeenCalledWith("m1");
    });
  });

  it("loads the remaining calendars when one of them fails", async () => {
    const store = makeStore();
    api.getCalendarView.mockImplementation(async id => {
      if (id === "broken") throw new Error("throttled");
      return [{ id: "e1" }];
    });
    const result = await store.dispatch(loadEvents({ ...week, calendarIds: ["cal", "broken"] }) as any);
    expect(loadEvents.fulfilled.match(result)).toBe(true);
    const state = store.getState().calendar;
    expect(state.events.cal.map(e => e.id)).toEqual(["e1"]);
    expect(state.calendarErrors).toEqual({ broken: "throttled" });
    expect(state.loading).toEqual({});
  });

  it("reports how many imported events failed", async () => {
    const store = makeStore();
    api.postEvents.mockResolvedValue(2);
    const result = await store.dispatch(importEvents({ calendarId: "cal", events: [{ subject: "a" }, { subject: "b" }, { subject: "c" }] }) as any);
    expect(result.payload).toEqual({ imported: 2, failed: 1 });
    expect(api.postEvents).toHaveBeenCalledWith("cal", [{ subject: "a" }, { subject: "b" }, { subject: "c" }]);
    expect(store.getState().alerts.stack.at(-1)).toMatchObject({ severity: "warning", params: { imported: 2, failed: 1 } });
  });

  it("rejects an import the server refused as a whole", async () => {
    const store = makeStore();
    api.postEvents.mockRejectedValue(new Error("offline"));
    const result = await store.dispatch(importEvents({ calendarId: "cal", events: [{ subject: "a" }] }) as any);
    expect(importEvents.rejected.match(result)).toBe(true);
    expect(store.getState().alerts.stack.at(-1)).toMatchObject({ severity: "error", message: "offline" });
  });
});

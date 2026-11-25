import { describe, expect, it } from "vitest";
import type { Event, Message } from "microsoft-graph";
import { isOwnMeeting } from "../meetings";

describe("isOwnMeeting", () => {
  const invitation: Message = { id: "m", from: { emailAddress: { address: "Me@Example.com" } } };

  it("goes by the sender until the calendar entry is known", () => {
    expect(isOwnMeeting(invitation, null, "me@example.com")).toBe(true);
    expect(isOwnMeeting(invitation, null, "other@example.com")).toBe(false);
    expect(isOwnMeeting(invitation, null, undefined)).toBe(false);
  });

  it("goes by the calendar entry once it is there", () => {
    expect(isOwnMeeting(invitation, { id: "e", isOrganizer: true } as Event, "other@example.com")).toBe(true);
    expect(isOwnMeeting(invitation, { id: "e", responseStatus: { response: "organizer" } } as Event, undefined)).toBe(true);
    expect(isOwnMeeting(invitation, { id: "e", isOrganizer: false, responseStatus: { response: "notResponded" } } as Event, "me@example.com")).toBe(false);
  });
});

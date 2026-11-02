import { beforeEach, describe, expect, it } from "vitest";
import { forgetLocations, lastLocation, rememberLocation } from "../layout/lastLocation";

describe("lastLocation", () => {
  beforeEach(() => forgetLocations());

  it("falls back to the module root", () => {
    expect(lastLocation("/calendar")).toBe("/calendar");
  });

  it("returns to the last place of each module", () => {
    rememberLocation("/calendar/week/2026-03-02");
    rememberLocation("/mail/archive/AAMk=");
    rememberLocation("/mail/archive");
    expect(lastLocation("/calendar")).toBe("/calendar/week/2026-03-02");
    expect(lastLocation("/mail")).toBe("/mail/archive");
    expect(lastLocation("/tasks")).toBe("/tasks");
  });

  it("ignores the sign-in page and the root", () => {
    rememberLocation("/login");
    rememberLocation("/");
    expect(lastLocation("/login")).toBe("/login");
    expect(lastLocation("/mail")).toBe("/mail");
  });

  it("forgets everything on sign-out", () => {
    rememberLocation("/notes/42");
    forgetLocations();
    expect(lastLocation("/notes")).toBe("/notes");
  });
});

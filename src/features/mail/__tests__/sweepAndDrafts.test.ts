import { beforeEach, describe, expect, it, vi } from "vitest";
import { combineReducers, configureStore } from "@reduxjs/toolkit";
import type { Message } from "microsoft-graph";
import mailReducer, {
  fetchRoaming, loadFolders, messagesRemoved, openDraftClosed, pushRoaming, registerComposeFlusher, saveDraft, startCompose, sweepSender, updatePrefs,
} from "../mailSlice";
import alertsReducer, { removeAlert } from "../../alerts/alertsSlice";
import sessionReducer from "../../session/sessionSlice";
import * as messagesApi from "../../../api/messages";
import * as foldersApi from "../../../api/folders";
import * as rulesApi from "../../../api/rules";
import { ApiError } from "../../../api/graph";
import { saveRoamingStamp } from "../prefs";
import { ROAMING_MAX_BYTES } from "../roaming";
import { popoutKind, popoutUrl, sweepTargets } from "../utils";
import type { ExtendedMailFolder } from "../../../types/messages";

vi.mock("../../../api/messages", () => ({
  getSenderMessages: vi.fn(),
  moveMessages: vi.fn(),
  createDraft: vi.fn(),
  updateDraft: vi.fn(),
  getMessage: vi.fn(),
  getDraft: vi.fn(),
  getAttachments: vi.fn(),
}));
vi.mock("../../../api/folders", () => ({
  getMailFolders: vi.fn(),
  getRoamingSettings: vi.fn(),
  setRoamingSettings: vi.fn(),
}));
vi.mock("../../../api/rules", () => ({
  createMessageRule: vi.fn(),
}));

const api = vi.mocked(messagesApi);
const folderApi = vi.mocked(foldersApi);
const rules = vi.mocked(rulesApi);

const FOLDERS: ExtendedMailFolder[] = [
  { id: "inbox", displayName: "Inbox", wellKnownName: "inbox", childFolders: [] },
  { id: "deleted", displayName: "Deleted Items", wellKnownName: "deleteditems", childFolders: [] },
];

function makeStore() {
  const store = configureStore({
    reducer: combineReducers({ mail: mailReducer, alerts: alertsReducer, session: sessionReducer }),
    middleware: gdm => gdm({ serializableCheck: false }),
  });
  store.dispatch(loadFolders.fulfilled(FOLDERS, "init"));
  return store;
}
type TestStore = ReturnType<typeof makeStore>;
const run = (store: TestStore, action: any) => (store.dispatch as any)(action);

const mail = (id: string, receivedDateTime: string): Message => ({ id, receivedDateTime, parentFolderId: "inbox" });

beforeEach(() => {
  vi.resetAllMocks();
  folderApi.getMailFolders.mockResolvedValue({ value: FOLDERS, count: FOLDERS.length });
  registerComposeFlusher(null);
});

describe("sweepTargets", () => {
  const now = new Date("2024-09-20T12:00:00Z");
  const messages = [mail("old", "2024-08-01T10:00:00Z"), mail("new", "2024-09-19T10:00:00Z"), mail("mid", "2024-09-12T10:00:00Z")];

  it("takes everything, or all but the latest, or what is older than ten days", () => {
    expect(sweepTargets(messages, "all", now)).toEqual(["new", "mid", "old"]);
    expect(sweepTargets(messages, "allAndFuture", now)).toEqual(["new", "mid", "old"]);
    expect(sweepTargets(messages, "keepLatest", now)).toEqual(["mid", "old"]);
    expect(sweepTargets(messages, "olderThan10Days", now)).toEqual(["old"]);
  });
});

describe("sweepSender", () => {
  const arg = { folderId: "inbox", address: "news@example.com", destinationId: "deleted", ruleName: "Move messages from news@example.com" };

  it("moves the sender's messages out of the folder", async () => {
    const store = makeStore();
    api.getSenderMessages.mockResolvedValue([mail("a", "2024-09-01T10:00:00Z"), mail("b", "2024-09-02T10:00:00Z")]);
    api.moveMessages.mockResolvedValue([{ id: "0", status: 201, body: { id: "b2" } }, { id: "1", status: 201, body: { id: "a2" } }]);
    const result = await run(store, sweepSender({ ...arg, mode: "keepLatest" }));
    expect(api.getSenderMessages).toHaveBeenCalledWith("inbox", "news@example.com");
    expect(api.moveMessages).toHaveBeenCalledWith(["a"], "deleted");
    expect(rules.createMessageRule).not.toHaveBeenCalled();
    expect(result.payload).toBe(1);
  });

  it("adds an inbox rule for future mail", async () => {
    const store = makeStore();
    api.getSenderMessages.mockResolvedValue([]);
    rules.createMessageRule.mockResolvedValue({});
    await run(store, sweepSender({ ...arg, mode: "allAndFuture" }));
    expect(rules.createMessageRule).toHaveBeenCalledWith(expect.objectContaining({
      displayName: arg.ruleName,
      conditions: { senderContains: ["news@example.com"] },
      actions: { moveToFolder: "deleted", stopProcessingRules: true },
    }));
    expect(api.moveMessages).not.toHaveBeenCalled();
  });

  it("says so when there is nothing to sweep", async () => {
    const store = makeStore();
    api.getSenderMessages.mockResolvedValue([mail("a", "2024-09-01T10:00:00Z")]);
    await run(store, sweepSender({ ...arg, mode: "keepLatest" }));
    expect(api.moveMessages).not.toHaveBeenCalled();
    expect(store.getState().alerts.stack.at(-1)?.message).toBe("There are no messages to sweep");
  });
});

describe("open drafts", () => {
  let opened = 0;
  // Keys come from the clock, tests run within the same millisecond
  async function open(store: TestStore, arg: Parameters<typeof startCompose>[0]) {
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + ++opened);
    await run(store, startCompose(arg));
    now.mockRestore();
  }

  it("keeps the saved draft as a tab when another message is started", async () => {
    const store = makeStore();
    await open(store, { mode: "new" });
    api.createDraft.mockResolvedValue({ id: "d1" });
    await run(store, saveDraft({ patch: { subject: "First" }, silent: true }));
    await open(store, { mode: "new" });
    expect(store.getState().mail.openDrafts).toEqual([{ draftId: "d1", subject: "First" }]);
    expect(store.getState().mail.compose?.draftId).toBeUndefined();
  });

  it("drops an untouched message instead of keeping a tab", async () => {
    const store = makeStore();
    await open(store, { mode: "new" });
    await open(store, { mode: "new" });
    expect(store.getState().mail.openDrafts).toEqual([]);
  });

  it("swaps the tab with the message being written", async () => {
    const store = makeStore();
    await open(store, { mode: "new" });
    api.createDraft.mockResolvedValueOnce({ id: "d1" });
    await run(store, saveDraft({ patch: { subject: "First" }, silent: true }));
    await open(store, { mode: "new" });
    api.createDraft.mockResolvedValueOnce({ id: "d2" });
    await run(store, saveDraft({ patch: { subject: "Second" }, silent: true }));
    api.getDraft.mockResolvedValue({ id: "d1", subject: "First" });
    await open(store, { mode: "draft", originalId: "d1" });
    expect(store.getState().mail.compose?.draftId).toBe("d1");
    expect(store.getState().mail.openDrafts).toEqual([{ draftId: "d2", subject: "Second" }]);
  });

  it("brings the open draft back instead of loading it again", async () => {
    const store = makeStore();
    await open(store, { mode: "new" });
    api.createDraft.mockResolvedValue({ id: "d1" });
    await run(store, saveDraft({ patch: { subject: "First" }, silent: true }));
    const key = store.getState().mail.compose?.key;
    await open(store, { mode: "draft", originalId: "d1" });
    expect(api.getDraft).not.toHaveBeenCalled();
    expect(store.getState().mail.compose?.key).toBe(key);
    expect(store.getState().mail.openDrafts).toEqual([]);
  });

  it("closes tabs on request and when the draft is gone", async () => {
    const store = makeStore();
    for (const id of ["d1", "d2"]) {
      await open(store, { mode: "new" });
      api.createDraft.mockResolvedValueOnce({ id });
      await run(store, saveDraft({ patch: { subject: id }, silent: true }));
    }
    await open(store, { mode: "new" });
    expect(store.getState().mail.openDrafts.map(d => d.draftId)).toEqual(["d1", "d2"]);
    store.dispatch(openDraftClosed("d1"));
    store.dispatch(messagesRemoved(["d2"]));
    expect(store.getState().mail.openDrafts).toEqual([]);
  });
});

describe("roaming", () => {
  it("offers settings from the mailbox that are newer", async () => {
    const store = makeStore();
    saveRoamingStamp(100);
    folderApi.getRoamingSettings.mockResolvedValue(JSON.stringify({ updated: 200, prefs: { density: "compact" } }));
    const result = await run(store, fetchRoaming());
    expect(result.payload.remote.prefs).toEqual({ density: "compact" });
    expect(result.payload.ahead).toBe(false);
  });

  it("reports this browser as ahead when the mailbox has nothing or older settings", async () => {
    const store = makeStore();
    saveRoamingStamp(300);
    folderApi.getRoamingSettings.mockResolvedValue(null);
    expect((await run(store, fetchRoaming())).payload).toEqual({ remote: null, ahead: true });
    folderApi.getRoamingSettings.mockResolvedValue(JSON.stringify({ updated: 200, prefs: {} }));
    expect((await run(store, fetchRoaming())).payload).toEqual({ remote: null, ahead: true });
    folderApi.getRoamingSettings.mockResolvedValue(JSON.stringify({ updated: 300, prefs: {} }));
    expect((await run(store, fetchRoaming())).payload).toEqual({ remote: null, ahead: false });
  });

  it("tells a backend that cannot keep the settings from a failed request", async () => {
    const store = makeStore();
    folderApi.getRoamingSettings.mockRejectedValue(new ApiError("Not supported", 501));
    expect((await run(store, fetchRoaming())).payload).toEqual({ remote: null, ahead: false, unsupported: true });
    folderApi.getRoamingSettings.mockRejectedValue(new ApiError("Service unavailable", 503));
    expect(fetchRoaming.rejected.match(await run(store, fetchRoaming()))).toBe(true);
    folderApi.getRoamingSettings.mockRejectedValue(new ApiError("No connection", 0, "NetworkError"));
    expect(fetchRoaming.rejected.match(await run(store, fetchRoaming()))).toBe(true);
  });

  it("writes the snapshot with a time stamp", async () => {
    const store = makeStore();
    folderApi.setRoamingSettings.mockResolvedValue(undefined);
    await run(store, pushRoaming());
    const sent = JSON.parse(folderApi.setRoamingSettings.mock.calls[0][0]);
    expect(sent.updated).toBeGreaterThan(0);
    expect(sent.prefs).not.toHaveProperty("listWidth");
    expect(sent.favoriteFolders).toEqual([]);
  });
});

describe("roaming settings that are too large", () => {
  it("keeps a large signature in the browser and says so once", async () => {
    const store = makeStore();
    folderApi.setRoamingSettings.mockResolvedValue(undefined);
    store.dispatch(updatePrefs({ signature: `<img src="data:image/png;base64,${"A".repeat(300000)}">`, density: "compact" }));
    await run(store, pushRoaming());
    const sent = folderApi.setRoamingSettings.mock.calls[0][0];
    expect(new TextEncoder().encode(sent).length).toBeLessThanOrEqual(ROAMING_MAX_BYTES);
    expect(JSON.parse(sent).prefs).not.toHaveProperty("signature");
    expect(JSON.parse(sent).prefs.density).toBe("compact");
    const warned = () => store.getState().alerts.stack.filter(a => a.severity === "warning");
    expect(warned()).toHaveLength(1);
    // Closed by the user, the next change of a setting does not bring it back
    store.dispatch(removeAlert(warned()[0].id));
    await run(store, pushRoaming());
    expect(warned()).toHaveLength(0);
    // A signature that fits roams again
    store.dispatch(updatePrefs({ signature: "<b>Me</b>" }));
    await run(store, pushRoaming());
    expect(JSON.parse(folderApi.setRoamingSettings.mock.calls[2][0]).prefs.signature).toBe("<b>Me</b>");
    expect(warned()).toHaveLength(0);
  });

  it("tells the user when the mailbox refuses the settings", async () => {
    const store = makeStore();
    const errors = () => store.getState().alerts.stack.filter(a => a.severity === "error");
    folderApi.setRoamingSettings.mockRejectedValue(new ApiError("Service unavailable", 503));
    expect(pushRoaming.rejected.match(await run(store, pushRoaming()))).toBe(true);
    expect(errors()).toHaveLength(0);
    folderApi.setRoamingSettings.mockRejectedValue(new ApiError("E-6081: extended property value is too long", 400));
    expect(pushRoaming.rejected.match(await run(store, pushRoaming()))).toBe(true);
    expect(errors()).toHaveLength(1);
    store.dispatch(removeAlert(errors()[0].id));
    expect(pushRoaming.rejected.match(await run(store, pushRoaming()))).toBe(true);
    expect(errors()).toHaveLength(0);
  });
});

describe("pop-out windows", () => {
  it("builds and recognises their URLs", () => {
    expect(popoutUrl("message", "inbox", "AAMk/a+b=", "/")).toBe("/mail/inbox/AAMk%2Fa%2Bb%3D?popout=message");
    expect(popoutUrl("compose", "drafts", "d1", "/next/")).toBe("/next/mail/drafts/d1?popout=compose");
    expect(popoutKind("?popout=message")).toBe("message");
    expect(popoutKind("?q=x&popout=compose")).toBe("compose");
    expect(popoutKind("?popout=other")).toBeNull();
    expect(popoutKind("")).toBeNull();
  });
});

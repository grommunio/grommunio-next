import { beforeEach, describe, expect, it, vi } from "vitest";
import { combineReducers, configureStore } from "@reduxjs/toolkit";
import type { Message } from "microsoft-graph";
import mailReducer, {
  clearNewArrivals, clearRecentArrivals,
  addDraftAttachments, adjustUnreadCount, classifyMessages, composeClosed, copyMessages, createComposeState, deleteFolder, deleteMessages, emptyFolder, loadAllFolders,
  loadFolders, loadMessageDetails, loadMessages, markFolderRead, messagesReceived, messagesRemoved, moveMessages, requestDelete, revalidateList,
  saveDraft, saveOpenCompose, sendCompose, setListFilter, setSelection, syncFolder, toggleFavoriteFolder, toggleFolderExpanded, togglePinned, updateMessages, updatePrefs,
} from "../mailSlice";
import { ApiError } from "../../../api/graph";
import alertsReducer from "../../alerts/alertsSlice";
import sessionReducer from "../../session/sessionSlice";
import * as messagesApi from "../../../api/messages";
import * as foldersApi from "../../../api/folders";
import type { ExtendedMailFolder } from "../../../types/messages";
import { selectRecentArrivals } from "../selectors";
import type { RootState } from "../../../store";

vi.mock("../../../api/messages", () => ({
  moveMessages: vi.fn(),
  copyMessages: vi.fn(),
  deleteMessages: vi.fn(),
  patchMessage: vi.fn(),
  patchMessages: vi.fn(),
  getMessagesDelta: vi.fn(),
  createDraft: vi.fn(),
  updateDraft: vi.fn(),
  sendDraft: vi.fn(),
  setDeferredSendTime: vi.fn(),
  clearDeferredSendTime: vi.fn(),
  sendMail: vi.fn(),
  createReply: vi.fn(),
  createForward: vi.fn(),
  deleteMessage: vi.fn(),
  getAttachments: vi.fn(),
  addFileAttachment: vi.fn(),
  getMessage: vi.fn(),
  getDraft: vi.fn(),
  getMessagesPage: vi.fn(),
  getMessagesById: vi.fn(),
  createInferenceOverride: vi.fn(),
}));
vi.mock("../../../api/folders", () => ({
  getMailFolders: vi.fn(),
  getChildFolders: vi.fn(),
  getFoldersById: vi.fn(),
  emptyFolder: vi.fn(),
  markFolderAsRead: vi.fn(),
  deleteMailFolder: vi.fn(),
}));

const api = vi.mocked(messagesApi);
const folderApi = vi.mocked(foldersApi);

const FOLDERS: ExtendedMailFolder[] = [
  { id: "inbox", displayName: "Inbox", wellKnownName: "inbox", unreadItemCount: 5, childFolders: [] },
  { id: "deleted", displayName: "Deleted Items", wellKnownName: "deleteditems", childFolders: [] },
  { id: "archive", displayName: "Archive", wellKnownName: "archive", childFolders: [] },
  { id: "other", displayName: "Other", wellKnownName: "custom", unreadItemCount: 1, childFolders: [] },
];

const msg = (id: string, folder: string, extra: Partial<Message> = {}): Message =>
  ({ id, parentFolderId: folder, isRead: true, receivedDateTime: "2024-09-01T10:00:00Z", ...extra });

function makeStore() {
  const store = configureStore({
    reducer: combineReducers({ mail: mailReducer, alerts: alertsReducer, session: sessionReducer }),
    middleware: gdm => gdm({ serializableCheck: false }),
  });
  store.dispatch(loadFolders.fulfilled(FOLDERS, "init"));
  return store;
}
type TestStore = ReturnType<typeof makeStore>;
// The thunks are typed against the full RootState; the test store has the parts they use
const run = (store: TestStore, action: any) => (store.dispatch as any)(action);

function loadList(store: TestStore, folderId: string, messages: Message[], extra: { nextLink?: string } = {}) {
  const arg = { folderId };
  store.dispatch(loadMessages.pending("r-" + folderId, arg));
  store.dispatch(loadMessages.fulfilled({ key: `folder:${folderId}`, messages, total: messages.length, ...extra }, "r-" + folderId, arg));
}

beforeEach(() => {
  vi.resetAllMocks();
  folderApi.getMailFolders.mockResolvedValue({ value: FOLDERS, count: FOLDERS.length });
});

describe("moveMessages", () => {
  it("offers undo to the source folder captured before the optimistic removal", async () => {
    const store = makeStore();
    loadList(store, "inbox", [msg("a", "inbox"), msg("b", "inbox")]);
    api.moveMessages.mockResolvedValue([{ id: "0", status: 201, body: { id: "a2" } }]);
    await run(store, moveMessages({ ids: ["a"], destinationId: "archive" }));
    const alert = store.getState().alerts.stack.at(-1)!;
    expect(alert.undo).toEqual({ ids: ["a2"], destinationId: "inbox" });
    expect(alert.params).toEqual({ count: 1, folder: "Archive" });
    expect(store.getState().mail.lists["folder:inbox"].ids).toEqual(["b"]);
  });

  it("puts failed messages back at their position; missing batch responses count as failed", async () => {
    const store = makeStore();
    loadList(store, "inbox", [msg("a", "inbox"), msg("b", "inbox"), msg("c", "inbox")]);
    api.moveMessages.mockResolvedValue([{ id: "0", status: 201, body: { id: "a2" } }, { id: "1", status: 0 }]);
    await run(store, moveMessages({ ids: ["a", "b"], destinationId: "archive" }));
    const mail = store.getState().mail;
    expect(mail.lists["folder:inbox"].ids).toEqual(["b", "c"]);
    expect(mail.lists["folder:inbox"].total).toBe(2);
    expect(mail.messages.b).toBeDefined();
    expect(store.getState().alerts.stack.at(-1)).toMatchObject({ severity: "error", params: { failed: 1, count: 2 } });
  });

  it("restores everything when the request fails", async () => {
    const store = makeStore();
    loadList(store, "inbox", [msg("a", "inbox"), msg("b", "inbox")]);
    api.moveMessages.mockRejectedValue(new Error("offline"));
    await run(store, moveMessages({ ids: ["a", "b"], destinationId: "archive" }));
    expect(store.getState().mail.lists["folder:inbox"].ids).toEqual(["a", "b"]);
  });

  it("has no undo when the messages came from several folders", async () => {
    const store = makeStore();
    store.dispatch({ type: "mail/messagesReceived", payload: [msg("a", "inbox"), msg("b", "other")] });
    api.moveMessages.mockResolvedValue([{ id: "0", status: 201, body: { id: "a2" } }, { id: "1", status: 201, body: { id: "b2" } }]);
    await run(store, moveMessages({ ids: ["a", "b"], destinationId: "archive" }));
    expect(store.getState().alerts.stack.at(-1)!.undo).toBeUndefined();
  });
});

describe("deleteMessages", () => {
  it("deletes only messages in Deleted Items permanently", async () => {
    const store = makeStore();
    store.dispatch({ type: "mail/messagesReceived", payload: [msg("a", "deleted"), msg("b", "inbox")] });
    api.deleteMessages.mockImplementation(async (ids: string[]) => ids.map((_id, i) => ({ id: String(i), status: 201, body: { id: "x" + i } })));
    await run(store, deleteMessages({ ids: ["a", "b"] }));
    expect(api.deleteMessages).toHaveBeenCalledWith(["a"], true);
    expect(api.deleteMessages).toHaveBeenCalledWith(["b"], false);
    const alert = store.getState().alerts.stack.at(-1)!;
    expect(alert.params).toEqual({ count: 1 });
    expect(alert.undo?.destinationId).toBe("inbox");
  });

  it("deletes messages in subfolders of Deleted Items permanently", async () => {
    const store = makeStore();
    store.dispatch(loadFolders.fulfilled([...FOLDERS.filter(f => f.id !== "deleted"),
      { id: "deleted", displayName: "Deleted Items", wellKnownName: "deleteditems", childFolders: [
        { id: "old", displayName: "Old", wellKnownName: "custom", parentFolderId: "deleted", childFolders: [] },
      ] }], "tree"));
    store.dispatch(messagesReceived([msg("a", "old")]));
    run(store, requestDelete(["a"]));
    expect(store.getState().mail.deleteConfirm).toEqual({ ids: ["a"], permanent: false, hard: true });
    api.deleteMessages.mockResolvedValue([{ id: "0", status: 204 }]);
    await run(store, deleteMessages({ ids: ["a"] }));
    expect(api.deleteMessages).toHaveBeenCalledWith(["a"], true);
    expect(api.deleteMessages).toHaveBeenCalledTimes(1);
  });

  it("asks for confirmation when configured or permanent", () => {
    const store = makeStore();
    store.dispatch({ type: "mail/messagesReceived", payload: [msg("a", "deleted"), msg("b", "inbox")] });
    run(store, requestDelete(["a"]));
    expect(store.getState().mail.deleteConfirm).toEqual({ ids: ["a"], permanent: false, hard: true });
    store.dispatch({ type: "mail/deleteConfirmClosed" });
    run(store, requestDelete(["b"]));
    expect(store.getState().mail.deleteConfirm).toBeNull();
    store.dispatch(updatePrefs({ confirmDelete: true }));
    run(store, requestDelete(["b"]));
    expect(store.getState().mail.deleteConfirm).toEqual({ ids: ["b"], permanent: false, hard: false });
    store.dispatch(updatePrefs({ confirmDelete: false }));
  });
});

describe("updateMessages", () => {
  it("adjusts unread counts and reverts them on failure", async () => {
    const store = makeStore();
    store.dispatch({ type: "mail/messagesReceived", payload: [msg("a", "inbox", { isRead: false })] });
    api.patchMessage.mockResolvedValue({ id: "a", isRead: true });
    await run(store, updateMessages({ ids: ["a"], props: { isRead: true } }));
    expect(store.getState().mail.folders.find(f => f.id === "inbox")!.unreadItemCount).toBe(4);

    api.patchMessage.mockRejectedValue(new Error("nope"));
    await run(store, updateMessages({ ids: ["a"], props: { isRead: false } }));
    expect(store.getState().mail.folders.find(f => f.id === "inbox")!.unreadItemCount).toBe(4);
    expect(store.getState().mail.messages.a.isRead).toBe(true);
  });

  it("moves the next page of a filtered list with rows that stop matching", async () => {
    const store = makeStore();
    const arg = { folderId: "inbox", filter: "unread" as const };
    const unread = ["a", "b", "c"].map(id => msg(id, "inbox", { isRead: false }));
    store.dispatch(loadMessages.pending("r", arg));
    store.dispatch(loadMessages.fulfilled({ key: "folder:inbox", messages: unread, total: 10, nextLink: "u?$filter=x&$skip=3" }, "r", arg));
    const list = () => store.getState().mail.lists["folder:inbox"];

    api.patchMessage.mockResolvedValue({ id: "a", isRead: true });
    await run(store, updateMessages({ ids: ["a"], props: { isRead: true } }));
    // The row stays, the server has one match less in front of the next page
    expect(list()).toMatchObject({ ids: ["a", "b", "c"], total: 9, nextLink: "u?$filter=x&$skip=2" });

    // A flag does not change what the unread filter matches
    api.patchMessage.mockResolvedValue({ id: "b", flag: { flagStatus: "flagged" } });
    await run(store, updateMessages({ ids: ["b"], props: { flag: { flagStatus: "flagged" } } }));
    expect(list().nextLink).toBe("u?$filter=x&$skip=2");

    api.patchMessage.mockResolvedValue({ id: "a", isRead: false });
    await run(store, updateMessages({ ids: ["a"], props: { isRead: false } }));
    expect(list()).toMatchObject({ total: 10, nextLink: "u?$filter=x&$skip=3" });

    api.patchMessages.mockRejectedValue(new Error("nope"));
    await run(store, updateMessages({ ids: ["b", "c"], props: { isRead: true } }));
    expect(list()).toMatchObject({ total: 10, nextLink: "u?$filter=x&$skip=3" });

    api.patchMessages.mockResolvedValue([{ id: "0", status: 200, body: { id: "b", isRead: true } }, { id: "1", status: 500 }]);
    await run(store, updateMessages({ ids: ["b", "c"], props: { isRead: true } }));
    expect(list()).toMatchObject({ total: 9, nextLink: "u?$filter=x&$skip=2" });
  });
});

describe("copyMessages", () => {
  it("has a loaded destination list load again", async () => {
    const store = makeStore();
    loadList(store, "inbox", [msg("a", "inbox")]);
    loadList(store, "other", [msg("x", "other")]);
    api.copyMessages.mockResolvedValue([{ id: "0", status: 201, body: { id: "a-copy" } }]);
    await run(store, copyMessages({ ids: ["a"], destinationId: "other" }));
    expect(store.getState().mail.lists["folder:other"].loaded).toBe(false);
    expect(store.getState().mail.lists["folder:inbox"].loaded).toBe(true);
  });
});

describe("loadMessages", () => {
  it("drops results of a superseded request", () => {
    const store = makeStore();
    store.dispatch(loadMessages.pending("first", { folderId: "inbox" }));
    store.dispatch(loadMessages.pending("second", { folderId: "inbox", filter: "unread" }));
    store.dispatch(loadMessages.fulfilled({ key: "folder:inbox", messages: [msg("old", "inbox")] }, "first", { folderId: "inbox" }));
    let list = store.getState().mail.lists["folder:inbox"];
    expect(list.loading).toBe(true);
    expect(list.ids).toEqual([]);
    store.dispatch(loadMessages.fulfilled({ key: "folder:inbox", messages: [msg("new", "inbox")] }, "second", { folderId: "inbox", filter: "unread" }));
    list = store.getState().mail.lists["folder:inbox"];
    expect(list.ids).toEqual(["new"]);
    expect(list.filter).toBe("unread");
  });

  it("loads a changed view again after its request was aborted", () => {
    const store = makeStore();
    loadList(store, "inbox", [msg("a", "inbox")]);
    const arg = { folderId: "inbox", inference: "other" as const };
    store.dispatch(loadMessages.pending("tab", arg));
    store.dispatch(loadMessages.rejected({ name: "AbortError", message: "Aborted" } as Error, "tab", arg));
    expect(store.getState().mail.lists["folder:inbox"]).toMatchObject({ ids: [], loading: false, loaded: false });
  });
});

describe("revalidateList", () => {
  const page2 = "https://graph/messages?$top=2&$skip=4";

  it("removes rows deleted elsewhere and keeps later pages and new mail", async () => {
    const store = makeStore();
    loadList(store, "other", [msg("a", "other"), msg("b", "other"), msg("c", "other"), msg("d", "other")], { nextLink: page2 });
    store.dispatch(setSelection(["b", "d"]));
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60000);
    api.getMessagesPage.mockResolvedValue({ value: [msg("n", "other"), msg("a", "other", { isRead: false }), msg("c", "other")], nextLink: "p2", count: 9 });
    await run(store, revalidateList("folder:other"));
    vi.restoreAllMocks();
    const { lists, messages, selection } = store.getState().mail;
    expect(lists["folder:other"]).toMatchObject({ ids: ["n", "a", "c", "d"], nextLink: page2, total: 9, refreshing: false });
    expect(messages.b).toBeUndefined();
    expect(messages.a.isRead).toBe(false);
    expect(selection).toEqual(["d"]);
  });

  it("keeps messages that only left a filtered view", async () => {
    const store = makeStore();
    store.dispatch(loadMessages.pending("r", { folderId: "other", filter: "unread" }));
    store.dispatch(loadMessages.fulfilled({ key: "folder:other", messages: [msg("a", "other"), msg("b", "other")] }, "r", { folderId: "other", filter: "unread" }));
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60000);
    api.getMessagesPage.mockResolvedValue({ value: [msg("b", "other")] });
    await run(store, revalidateList("folder:other"));
    vi.restoreAllMocks();
    expect(store.getState().mail.lists["folder:other"].ids).toEqual(["b"]);
    expect(store.getState().mail.messages.a).toBeDefined();
  });

  it("does not run right after a load or while the list is busy", async () => {
    const store = makeStore();
    loadList(store, "other", [msg("a", "other")]);
    await run(store, revalidateList("folder:other"));
    expect(api.getMessagesPage).not.toHaveBeenCalled();
  });

  it("keeps a row the sync inserted while the page was loading", async () => {
    const store = makeStore();
    loadList(store, "other", [msg("a", "other"), msg("b", "other")]);
    api.getMessagesDelta.mockResolvedValueOnce({ value: [], removed: [], deltaLink: "d1" });
    await run(store, syncFolder("other"));
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60000);
    let release: (page: any) => void = () => undefined;
    api.getMessagesPage.mockReturnValue(new Promise(resolve => { release = resolve; }));
    const pending = run(store, revalidateList("folder:other"));
    api.getMessagesDelta.mockResolvedValueOnce({ value: [msg("new", "other", { receivedDateTime: "2024-09-02T10:00:00Z" })], removed: [], deltaLink: "d2" });
    await run(store, syncFolder("other"));
    release({ value: [msg("a", "other")] });
    await pending;
    vi.restoreAllMocks();
    expect(store.getState().mail.lists["folder:other"].ids).toEqual(["new", "a"]);
    expect(store.getState().mail.messages.new).toBeDefined();
  });
});

describe("loadMessageDetails", () => {
  it("drops the row of a message that no longer exists", async () => {
    const store = makeStore();
    loadList(store, "inbox", [msg("a", "inbox"), msg("b", "inbox")]);
    api.getMessage.mockRejectedValue(new ApiError("Not found", 404, "ErrorItemNotFound"));
    await run(store, loadMessageDetails("a"));
    expect(store.getState().mail.lists["folder:inbox"].ids).toEqual(["b"]);
    expect(store.getState().mail.messages.a).toBeUndefined();
  });
});

describe("emptyFolder", () => {
  it("removes the messages from selection and details", async () => {
    const store = makeStore();
    loadList(store, "other", [msg("a", "other"), msg("b", "other")]);
    store.dispatch(setSelection(["a"]));
    folderApi.emptyFolder.mockResolvedValue(2);
    await run(store, emptyFolder("other"));
    expect(store.getState().mail.selection).toEqual([]);
    expect(store.getState().mail.messages.a).toBeUndefined();
  });

  it("drops pinned rows from pages that were not loaded", async () => {
    const store = makeStore();
    store.dispatch(messagesReceived([msg("old", "other"), msg("keep", "inbox")]));
    ["old", "keep"].forEach(id => store.dispatch(togglePinned(id)));
    const arg = { folderId: "other" };
    store.dispatch(loadMessages.pending("r", arg));
    store.dispatch(loadMessages.fulfilled({ key: "folder:other", messages: [msg("a", "other")], total: 30, pins: { old: msg("old", "other") } }, "r", arg));
    expect(store.getState().mail.lists["folder:other"].pinnedIds).toEqual(["old"]);
    folderApi.emptyFolder.mockResolvedValue(30);
    await run(store, emptyFolder("other"));
    const mail = store.getState().mail;
    expect(mail.lists["folder:other"]).toMatchObject({ ids: [], total: 0 });
    expect(mail.lists["folder:other"].pinnedIds).toBeUndefined();
    expect(mail.messages.old).toBeUndefined();
    expect(mail.pinned).toEqual(["keep"]);
  });
});

describe("folder actions", () => {
  it("marks every known message of the folder as read and blocks a second run meanwhile", async () => {
    const store = makeStore();
    loadList(store, "other", [msg("a", "other", { isRead: false })]);
    // Known from a search or a conversation, not in the folder's list
    store.dispatch(messagesReceived([msg("s", "other", { isRead: false }), msg("i", "inbox", { isRead: false })]));
    let release: (n: number) => void = () => undefined;
    folderApi.markFolderAsRead.mockReturnValue(new Promise(resolve => { release = resolve; }));
    const pending = run(store, markFolderRead("other"));
    expect(store.getState().mail.busyFolders).toEqual(["other"]);
    await run(store, markFolderRead("other"));
    await run(store, emptyFolder("other"));
    expect(folderApi.markFolderAsRead).toHaveBeenCalledTimes(1);
    expect(folderApi.emptyFolder).not.toHaveBeenCalled();
    release(2);
    await pending;
    const { messages, busyFolders, folders } = store.getState().mail;
    expect(busyFolders).toEqual([]);
    expect([messages.a.isRead, messages.s.isRead, messages.i.isRead]).toEqual([true, true, false]);
    expect(folders.find(f => f.id === "other")?.unreadItemCount).toBe(0);
  });

  it("shows the server state when an action stops half way", async () => {
    const store = makeStore();
    loadList(store, "other", [msg("a", "other", { isRead: false }), msg("b", "other", { isRead: false })]);
    folderApi.markFolderAsRead.mockRejectedValue(new ApiError("Some messages could not be processed", 0, "PartialFailure"));
    api.getMessagesPage.mockResolvedValue({ value: [msg("a", "other"), msg("b", "other", { isRead: false })], count: 2 });
    await run(store, markFolderRead("other"));
    await vi.waitFor(() => expect(store.getState().mail.messages.a.isRead).toBe(true));
    const mail = store.getState().mail;
    expect(mail.messages.b.isRead).toBe(false);
    expect(mail.busyFolders).toEqual([]);
    expect(folderApi.getMailFolders).toHaveBeenCalled();
    expect(store.getState().alerts.stack.at(-1)).toMatchObject({ severity: "error" });
  });
});

describe("syncFolder", () => {
  it("applies the filter of the list to synced messages", async () => {
    const store = makeStore();
    const at = (day: number) => `2024-09-0${day}T10:00:00Z`;
    loadList(store, "other", [msg("n", "other", { isRead: false, receivedDateTime: at(5) }), msg("o", "other", { isRead: false, receivedDateTime: at(1) })]);
    store.dispatch(setListFilter({ key: "folder:other", filter: "unread" }));
    loadList(store, "other", [msg("n", "other", { isRead: false, receivedDateTime: at(5) }), msg("o", "other", { isRead: false, receivedDateTime: at(1) })]);
    store.dispatch(setSelection(["n"]));
    api.getMessagesDelta.mockResolvedValueOnce({ value: [], removed: [], deltaLink: "d1" });
    await run(store, syncFolder("other"));
    api.getMessagesDelta.mockResolvedValueOnce({
      value: [
        msg("unread", "other", { isRead: false, receivedDateTime: at(3) }),
        msg("read", "other", { receivedDateTime: at(4) }),
        // Read in another client
        msg("o", "other", { receivedDateTime: at(1) }),
      ],
      removed: [],
      deltaLink: "d2",
    });
    await run(store, syncFolder("other"));
    const mail = store.getState().mail;
    expect(mail.lists["folder:other"].ids).toEqual(["n", "unread"]);
    expect(mail.lists["folder:other"].total).toBe(2);
    expect(mail.selection).toEqual(["n"]);
    expect(api.getMessagesPage).not.toHaveBeenCalled();
  });

  it("reloads a list filtered by a search when new mail arrives", async () => {
    const store = makeStore();
    loadList(store, "other", [msg("a", "other")]);
    store.dispatch(setListFilter({ key: "folder:other", filter: "tome" }));
    loadList(store, "other", [msg("a", "other")]);
    api.getMessagesDelta.mockResolvedValueOnce({ value: [], removed: [], deltaLink: "d1" });
    await run(store, syncFolder("other"));
    api.getMessagesDelta.mockResolvedValueOnce({ value: [msg("new", "other", { receivedDateTime: "2024-09-02T10:00:00Z" })], removed: [], deltaLink: "d2" });
    api.getMessagesPage.mockResolvedValue({ value: [msg("new", "other"), msg("a", "other")], count: 2 });
    await run(store, syncFolder("other"));
    await vi.waitFor(() => expect(store.getState().mail.lists["folder:other"].ids).toEqual(["new", "a"]));
  });

  it("keeps the delta link across reloads and inserts arrivals by date", async () => {
    const store = makeStore();
    loadList(store, "inbox", [msg("n", "inbox", { receivedDateTime: "2024-09-03T10:00:00Z" }), msg("o", "inbox", { receivedDateTime: "2024-09-01T10:00:00Z" })]);
    api.getMessagesDelta.mockResolvedValueOnce({ value: [], removed: [], deltaLink: "d1" });
    await run(store, syncFolder("inbox"));
    expect(store.getState().mail.sync.inbox.deltaLink).toBe("d1");

    // A reload keeps the delta link
    loadList(store, "inbox", [msg("n", "inbox", { receivedDateTime: "2024-09-03T10:00:00Z" }), msg("o", "inbox", { receivedDateTime: "2024-09-01T10:00:00Z" })]);
    const now = new Date().toISOString();
    api.getMessagesDelta.mockResolvedValueOnce({
      value: [msg("mid", "inbox", { receivedDateTime: "2024-09-02T10:00:00Z" }), msg("new", "inbox", { receivedDateTime: now, isRead: false })],
      removed: ["o"],
      deltaLink: "d2",
    });
    await run(store, syncFolder("inbox"));
    expect(api.getMessagesDelta).toHaveBeenLastCalledWith("inbox", "d1");
    const mail = store.getState().mail;
    expect(mail.lists["folder:inbox"].ids).toEqual(["new", "n", "mid"]);
    // Only the recent unread message is announced
    expect(mail.newArrivals).toEqual(["new"]);
    // And stays listed for the notifications until it is read
    expect(selectRecentArrivals(store.getState() as unknown as RootState).map(m => m.id)).toEqual(["new"]);
    store.dispatch(clearNewArrivals());
    expect(store.getState().mail.recentArrivals).toEqual(["new"]);
    store.dispatch(clearRecentArrivals());
    expect(store.getState().mail.recentArrivals).toEqual([]);
  });

  it("syncs Focused/Other lists by inference classification", async () => {
    const store = makeStore();
    store.dispatch(loadMessages.pending("f", { folderId: "inbox", inference: "focused" }));
    store.dispatch(loadMessages.fulfilled({ key: "folder:inbox", messages: [msg("x", "inbox", { inferenceClassification: "focused" })] }, "f", { folderId: "inbox", inference: "focused" }));
    api.getMessagesDelta.mockResolvedValueOnce({ value: [], removed: [], deltaLink: "d1" });
    await run(store, syncFolder("inbox"));
    api.getMessagesDelta.mockResolvedValueOnce({
      value: [
        msg("f1", "inbox", { inferenceClassification: "focused", receivedDateTime: "2024-09-05T10:00:00Z" }),
        msg("o1", "inbox", { inferenceClassification: "other", receivedDateTime: "2024-09-05T10:00:00Z" }),
        msg("x", "inbox", { inferenceClassification: "other" }),
      ],
      removed: [],
      deltaLink: "d2",
    });
    await run(store, syncFolder("inbox"));
    expect(store.getState().mail.lists["folder:inbox"].ids).toEqual(["f1"]);
  });

  it("treats an expired delta link like a first sync", async () => {
    const store = makeStore();
    api.getMessagesDelta.mockResolvedValueOnce({ value: [], removed: [], deltaLink: "d1" });
    await run(store, syncFolder("inbox"));
    api.getMessagesDelta.mockResolvedValueOnce({ value: [], removed: [], deltaLink: "fresh", reset: true });
    await run(store, syncFolder("inbox"));
    expect(store.getState().mail.sync.inbox.deltaLink).toBe("fresh");
    expect(store.getState().mail.newArrivals).toEqual([]);
  });

  const recentUnread = (id: string, folder: string) => msg(id, folder, { isRead: false, receivedDateTime: new Date().toISOString() });

  it("does not bring back messages removed while the sync was in flight", async () => {
    const store = makeStore();
    loadList(store, "inbox", [recentUnread("a", "inbox")]);
    api.getMessagesDelta.mockResolvedValueOnce({ value: [], removed: [], deltaLink: "d1" });
    await run(store, syncFolder("inbox"));
    let resolve: (r: Awaited<ReturnType<typeof api.getMessagesDelta>>) => void = () => undefined;
    api.getMessagesDelta.mockReturnValueOnce(new Promise(r => { resolve = r; }));
    const sync = run(store, syncFolder("inbox"));
    store.dispatch(messagesRemoved(["a"]));
    resolve({ value: [recentUnread("a", "inbox")], removed: [], deltaLink: "d2" });
    await sync;
    expect(store.getState().mail.lists["folder:inbox"].ids).toEqual([]);
    expect(store.getState().mail.newArrivals).toEqual([]);
  });

  it("announces new mail only in the inbox and not for messages the user moved there", async () => {
    const store = makeStore();
    api.getMessagesDelta.mockResolvedValue({ value: [], removed: [], deltaLink: "d1" });
    await run(store, syncFolder("other"));
    await run(store, syncFolder("inbox"));
    api.moveMessages.mockResolvedValue([{ id: "0", status: 201, body: { id: "moved" } }]);
    await run(store, moveMessages({ ids: ["x"], destinationId: "inbox", silent: true }));
    api.getMessagesDelta.mockResolvedValue({ value: [recentUnread("junk", "other"), recentUnread("moved", "inbox")], removed: [], deltaLink: "d2" });
    await run(store, syncFolder("other"));
    await run(store, syncFolder("inbox"));
    expect(store.getState().mail.newArrivals).toEqual([]);
  });
});

describe("undo and partial failures", () => {
  it("reloads the source list when undo moves unknown messages back", async () => {
    const store = makeStore();
    loadList(store, "inbox", [msg("b", "inbox")]);
    api.moveMessages.mockResolvedValue([{ id: "0", status: 201, body: { id: "a3" } }]);
    api.getMessagesPage.mockResolvedValue({ value: [msg("a3", "inbox"), msg("b", "inbox")] });
    await run(store, moveMessages({ ids: ["a2"], destinationId: "inbox", silent: true }));
    expect(api.getMessagesPage).toHaveBeenCalledWith("inbox", expect.anything(), expect.anything());
    await vi.waitFor(() => expect(store.getState().mail.lists["folder:inbox"].ids).toEqual(["a3", "b"]));
  });

  it("only rolls back the half of a delete that failed", async () => {
    const store = makeStore();
    loadList(store, "inbox", [msg("b", "inbox")]);
    store.dispatch({ type: "mail/messagesReceived", payload: [msg("a", "deleted")] });
    api.deleteMessages.mockImplementation(async (ids: string[], permanent: boolean) => {
      if (permanent) throw new Error("offline");
      return ids.map((_id, i) => ({ id: String(i), status: 201, body: { id: "x" + i } }));
    });
    await run(store, deleteMessages({ ids: ["a", "b"] }));
    const mail = store.getState().mail;
    expect(mail.messages.a).toBeDefined();
    expect(mail.messages.b).toBeUndefined();
    expect(mail.lists["folder:inbox"].ids).toEqual([]);
    expect(store.getState().alerts.stack.at(-1)).toMatchObject({ severity: "error", params: { failed: 1, count: 2 } });
  });
});

describe("folders", () => {
  it("refreshes subfolders below the second level", async () => {
    const store = makeStore();
    const deep: ExtendedMailFolder[] = [{ id: "inbox", displayName: "Inbox", wellKnownName: "inbox", childFolders: [
      { id: "l2", displayName: "L2", wellKnownName: "custom", parentFolderId: "inbox", childFolders: [
        { id: "l3", displayName: "L3", wellKnownName: "custom", parentFolderId: "l2", unreadItemCount: 1 },
      ] },
    ] }];
    store.dispatch(loadFolders.fulfilled(deep, "deep"));
    folderApi.getMailFolders.mockResolvedValue({ value: [{ ...deep[0], childFolders: [{ id: "l2", displayName: "L2", wellKnownName: "custom", parentFolderId: "inbox" }] }], count: 1 });
    folderApi.getChildFolders.mockResolvedValue([{ id: "l3", displayName: "L3", wellKnownName: "custom", parentFolderId: "l2", unreadItemCount: 7 }]);
    await run(store, loadFolders());
    expect(folderApi.getChildFolders).toHaveBeenCalledWith("l2", undefined);
    expect(store.getState().mail.folders[0].childFolders![0].childFolders![0].unreadItemCount).toBe(7);
  });

  it("loads the subfolders of expanded folders after a reload", async () => {
    const store = makeStore();
    store.dispatch(toggleFolderExpanded("inbox"));
    store.dispatch(toggleFolderExpanded("l2"));
    folderApi.getMailFolders.mockResolvedValue({ value: [
      { id: "inbox", displayName: "Inbox", wellKnownName: "inbox", childFolderCount: 1, childFolders: [
        { id: "l2", displayName: "L2", wellKnownName: "custom", parentFolderId: "inbox", childFolderCount: 1 },
      ] },
      { id: "other", displayName: "Other", wellKnownName: "custom", childFolderCount: 2 },
    ], count: 2 });
    folderApi.getChildFolders.mockResolvedValue([{ id: "l3", displayName: "L3", wellKnownName: "custom", parentFolderId: "l2" }]);
    await run(store, loadFolders());
    expect(folderApi.getChildFolders.mock.calls).toEqual([["l2", undefined]]);
    expect(store.getState().mail.folders[0].childFolders![0].childFolders![0].id).toBe("l3");
    store.dispatch(toggleFolderExpanded("inbox"));
    store.dispatch(toggleFolderExpanded("l2"));
  });

  it("looks up favorites outside the loaded tree and forgets deleted ones", async () => {
    const store = makeStore();
    ["inbox", "deep", "gone"].forEach(id => store.dispatch(toggleFavoriteFolder(id)));
    folderApi.getFoldersById.mockResolvedValue({ deep: { id: "deep", displayName: "Deep", wellKnownName: "custom", unreadItemCount: 2 }, gone: null });
    await run(store, loadFolders());
    await Promise.resolve();
    expect(folderApi.getFoldersById).toHaveBeenCalledWith(["deep", "gone"]);
    const { detachedFolders, favoriteFolders } = store.getState().mail;
    expect(detachedFolders.deep.unreadItemCount).toBe(2);
    expect(favoriteFolders).toEqual(["inbox", "deep"]);
    ["inbox", "deep"].forEach(id => store.dispatch(toggleFavoriteFolder(id)));
  });

  it("loads again when a local change outdated the running load", async () => {
    const store = makeStore();
    let release: (result: any) => void = () => undefined;
    folderApi.getMailFolders.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    const pending = run(store, loadFolders());
    store.dispatch(adjustUnreadCount({ folderId: "inbox", delta: -1 }));
    folderApi.getMailFolders.mockResolvedValue({ value: FOLDERS.map(f => f.id === "inbox" ? { ...f, unreadItemCount: 4 } : f), count: 4 });
    release({ value: FOLDERS, count: 4 });
    await pending;
    await vi.waitFor(() => expect(store.getState().mail.foldersLoading).toBe(false));
    expect(folderApi.getMailFolders).toHaveBeenCalledTimes(2);
    expect(store.getState().mail.folders[0].unreadItemCount).toBe(4);
  });

  it("empties folders inside Deleted Items permanently", async () => {
    const store = makeStore();
    store.dispatch(loadFolders.fulfilled([...FOLDERS.filter(f => f.id !== "deleted"),
      { id: "deleted", displayName: "Deleted Items", wellKnownName: "deleteditems", childFolders: [
        { id: "old", displayName: "Old", wellKnownName: "custom", parentFolderId: "deleted", childFolders: [] },
      ] }], "tree"));
    folderApi.emptyFolder.mockResolvedValue(0);
    await run(store, emptyFolder("old"));
    expect(folderApi.emptyFolder).toHaveBeenCalledWith("old", true);
    await run(store, emptyFolder("other"));
    expect(folderApi.emptyFolder).toHaveBeenLastCalledWith("other", false);
  });
});

describe("compose", () => {
  const draftsSettled = () => new Promise(resolve => setTimeout(resolve, 0));

  let opened = 0;
  // Keys come from the clock, tests run within the same millisecond
  async function openNew(store: TestStore) {
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + ++opened);
    await run(store, createComposeState({ mode: "new" }));
    now.mockRestore();
  }

  it("writes the sensitivity of a saved draft only when it changes", async () => {
    const store = makeStore();
    await openNew(store);
    api.createDraft.mockResolvedValue({ id: "d" });
    api.updateDraft.mockResolvedValue({});
    await run(store, saveDraft({ patch: { subject: "a", sensitivity: "normal" }, silent: true }));
    expect(api.createDraft.mock.calls[0][0]).not.toHaveProperty("singleValueExtendedProperties");
    await run(store, saveDraft({ patch: { subject: "b", sensitivity: "normal" }, silent: true }));
    expect(api.updateDraft).toHaveBeenLastCalledWith("d", { subject: "b" });
    await run(store, saveDraft({ patch: { sensitivity: "private" }, silent: true }));
    expect(api.updateDraft).toHaveBeenLastCalledWith("d", { singleValueExtendedProperties: [{ id: "Integer 0x0036", value: "2" }] });
    await run(store, saveDraft({ patch: { sensitivity: "private" }, silent: true }));
    expect(api.updateDraft).toHaveBeenLastCalledWith("d", {});
    await run(store, saveDraft({ patch: { sensitivity: "normal" }, silent: true }));
    expect(api.updateDraft).toHaveBeenLastCalledWith("d", { singleValueExtendedProperties: [{ id: "Integer 0x0036", value: "0" }] });
  });

  it("opens a plain text draft as text and keeps its sensitivity", async () => {
    const store = makeStore();
    api.getDraft.mockResolvedValue({
      id: "d9", subject: "Plain", body: { contentType: "text", content: "a < b\nsecond" }, replyTo: [{ emailAddress: { address: "r@example.com" } }],
      singleValueExtendedProperties: [{ id: "Integer 0x36", value: "3" }, { id: "Integer 0x0036", value: "3" }],
    });
    api.updateDraft.mockResolvedValue({});
    await run(store, createComposeState({ mode: "draft", originalId: "d9" }));
    const initial = store.getState().mail.compose!.initial;
    expect(initial).toMatchObject({ plainText: true, body: "a &lt; b<br>second", sensitivity: "confidential" });
    expect(initial.replyTo).toHaveLength(1);
    await run(store, saveDraft({ patch: { body: "<p>one</p><p>two<br>three</p>", plainText: true, sensitivity: "confidential" }, silent: true }));
    expect(api.updateDraft).toHaveBeenLastCalledWith("d9", { body: { contentType: "text", content: "one\ntwo\nthree" } });
  });

  it("serialises saves so only one draft is created", async () => {
    const store = makeStore();
    await openNew(store);
    let resolveCreate: (m: Message) => void = () => undefined;
    api.createDraft.mockReturnValue(new Promise(resolve => { resolveCreate = resolve; }));
    api.updateDraft.mockResolvedValue({});
    const first = run(store, saveDraft({ patch: { subject: "a" }, silent: true }));
    const second = run(store, saveDraft({ patch: { subject: "b" }, silent: true }));
    resolveCreate({ id: "draft1" });
    await Promise.all([first, second]);
    expect(api.createDraft).toHaveBeenCalledTimes(1);
    expect(api.updateDraft).toHaveBeenCalledWith("draft1", { subject: "b" });
    expect(store.getState().mail.compose?.draftId).toBe("draft1");
  });

  it("stays busy while saving as part of sending", async () => {
    const store = makeStore();
    await openNew(store);
    api.createDraft.mockResolvedValue({ id: "d" });
    await run(store, saveDraft({ patch: { subject: "a" }, silent: true }));
    let resolveUpdate: () => void = () => undefined;
    api.updateDraft.mockReturnValue(new Promise(resolve => { resolveUpdate = () => resolve({}); }));
    api.sendDraft.mockResolvedValue(undefined);
    const sending = run(store, sendCompose({ patch: { subject: "b" } }));
    await Promise.resolve();
    await Promise.resolve();
    expect(store.getState().mail.compose?.status).toBe("sending");
    resolveUpdate();
    await sending;
    expect(api.sendDraft).toHaveBeenCalledWith("d");
    expect(store.getState().mail.compose).toBeNull();
  });

  it("sends only once when send is triggered twice", async () => {
    const store = makeStore();
    await openNew(store);
    let resolveSend: () => void = () => undefined;
    api.sendMail.mockReturnValue(new Promise<void>(resolve => { resolveSend = resolve; }));
    const first = run(store, sendCompose({ patch: { subject: "a", toRecipients: [{ emailAddress: { address: "a@b.c" } }] } }));
    const second = run(store, sendCompose({ patch: { subject: "a", toRecipients: [{ emailAddress: { address: "a@b.c" } }] } }));
    resolveSend();
    await Promise.all([first, second]);
    expect(api.sendMail).toHaveBeenCalledTimes(1);
  });

  it("keeps the saved text for a form that is mounted again", async () => {
    const store = makeStore();
    await openNew(store);
    let resolveCreate: (m: Message) => void = () => undefined;
    api.createDraft.mockReturnValue(new Promise(resolve => { resolveCreate = resolve; }));
    const saving = run(store, saveDraft({ patch: { subject: "typed", body: "<p>text</p>" }, silent: true }));
    // Already while the request is running
    expect(store.getState().mail.compose?.initial).toMatchObject({ subject: "typed", body: "<p>text</p>" });
    resolveCreate({ id: "d" });
    await saving;
    expect(store.getState().mail.compose?.initial.subject).toBe("typed");
  });

  it("saves an open form on leaving, but not a closed one", async () => {
    const store = makeStore();
    await openNew(store);
    const key = store.getState().mail.compose!.key;
    api.createDraft.mockResolvedValue({ id: "d" });
    run(store, saveOpenCompose(key + 1, { subject: "other" }));
    run(store, saveOpenCompose(key, { subject: "left" }));
    await draftsSettled();
    expect(api.createDraft).toHaveBeenCalledTimes(1);
    expect(store.getState().mail.compose?.draftId).toBe("d");
    store.dispatch(composeClosed());
    run(store, saveOpenCompose(key, { subject: "late" }));
    await draftsSettled();
    expect(api.createDraft).toHaveBeenCalledTimes(1);
    expect(api.updateDraft).not.toHaveBeenCalled();
  });

  it("tracks uploads and waits for them before sending", async () => {
    const store = makeStore();
    await openNew(store);
    api.createDraft.mockResolvedValue({ id: "d" });
    api.updateDraft.mockResolvedValue({});
    api.sendDraft.mockResolvedValue(undefined);
    api.getAttachments.mockResolvedValue([{ id: "att", name: "big.bin", size: 3 }]);
    let finishUpload: () => void = () => undefined;
    let report: (fraction: number) => void = () => undefined;
    api.addFileAttachment.mockImplementation((_id, _file, _inline, _cid, onProgress) => new Promise(resolve => {
      report = onProgress!;
      finishUpload = () => resolve({ name: "big.bin" });
    }));
    const uploading = run(store, addDraftAttachments({ files: [new File(["abc"], "big.bin")], patch: { subject: "s" } }));
    expect(store.getState().mail.compose?.uploads).toMatchObject([{ name: "big.bin", size: 3, progress: 0 }]);
    await vi.waitFor(() => expect(api.addFileAttachment).toHaveBeenCalled());
    report(0.5);
    expect(store.getState().mail.compose?.uploads[0].progress).toBe(0.5);

    const sending = run(store, sendCompose({ patch: { subject: "s" } }));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(api.sendDraft).not.toHaveBeenCalled();
    finishUpload();
    await uploading;
    expect(store.getState().mail.compose?.uploads ?? []).toEqual([]);
    await sending;
    expect(api.sendDraft).toHaveBeenCalledWith("d");
    expect(store.getState().mail.compose).toBeNull();
  });

  it("keeps a failed upload for a retry and does not send without it", async () => {
    const store = makeStore();
    await openNew(store);
    api.createDraft.mockResolvedValue({ id: "d" });
    api.updateDraft.mockResolvedValue({});
    api.getAttachments.mockResolvedValue([{ id: "att", name: "a.txt" }]);
    api.addFileAttachment.mockRejectedValueOnce(new Error("Upload failed with status 500"));
    await run(store, addDraftAttachments({ files: [new File(["abc"], "a.txt")], patch: {} }));
    const failed = store.getState().mail.compose!.uploads;
    expect(failed).toMatchObject([{ name: "a.txt", error: "Upload failed with status 500" }]);
    expect(store.getState().mail.compose?.initial.attachments).toEqual([]);

    await run(store, sendCompose({ patch: {} }));
    expect(api.sendDraft).not.toHaveBeenCalled();
    expect(store.getState().mail.compose?.status).toBe("ready");

    api.addFileAttachment.mockResolvedValueOnce({ name: "a.txt" });
    await run(store, addDraftAttachments({ retryId: failed[0].id, patch: {} }));
    expect(store.getState().mail.compose?.uploads).toEqual([]);
    expect(store.getState().mail.compose?.initial.attachments).toEqual([{ id: "att", name: "a.txt" }]);
  });

  it("schedules through a draft and sets the send time before sending", async () => {
    const store = makeStore();
    await openNew(store);
    const order: string[] = [];
    api.createDraft.mockResolvedValue({ id: "d" });
    api.setDeferredSendTime.mockImplementation(async () => { order.push("time"); });
    api.sendDraft.mockImplementation(async () => { order.push("send"); });
    await run(store, sendCompose({ patch: { subject: "later" }, sendAt: "2030-01-01T08:00:00.000Z" }));
    expect(api.sendMail).not.toHaveBeenCalled();
    expect(api.setDeferredSendTime).toHaveBeenCalledWith("d", "2030-01-01T08:00:00.000Z");
    expect(order).toEqual(["time", "send"]);
    expect(store.getState().mail.compose).toBeNull();
  });

  it("takes the send time off again when a scheduled send failed and the user sends now", async () => {
    const store = makeStore();
    await openNew(store);
    const order: string[] = [];
    api.createDraft.mockResolvedValue({ id: "d" });
    api.updateDraft.mockResolvedValue({});
    api.setDeferredSendTime.mockResolvedValue(undefined);
    api.sendDraft.mockRejectedValueOnce(new ApiError("Too many requests", 429));
    await run(store, sendCompose({ patch: { subject: "later" }, sendAt: "2030-01-01T08:00:00.000Z" }));
    expect(store.getState().mail.compose).toMatchObject({ draftId: "d", status: "ready" });
    expect(api.clearDeferredSendTime).not.toHaveBeenCalled();
    api.clearDeferredSendTime.mockImplementation(async () => { order.push("clear"); });
    api.sendDraft.mockImplementation(async () => { order.push("send"); });
    await run(store, sendCompose({ patch: { subject: "now" } }));
    expect(api.clearDeferredSendTime).toHaveBeenCalledWith("d");
    expect(order).toEqual(["clear", "send"]);
    expect(store.getState().mail.compose).toBeNull();
  });

  it("does not send now while the send time cannot be taken off", async () => {
    const store = makeStore();
    await openNew(store);
    api.createDraft.mockResolvedValue({ id: "d" });
    api.updateDraft.mockResolvedValue({});
    api.setDeferredSendTime.mockResolvedValue(undefined);
    api.sendDraft.mockRejectedValueOnce(new ApiError("Too many requests", 429));
    await run(store, sendCompose({ patch: { subject: "later" }, sendAt: "2030-01-01T08:00:00.000Z" }));
    api.sendDraft.mockReset();
    api.clearDeferredSendTime.mockRejectedValue(new ApiError("Bad request", 400));
    await run(store, sendCompose({ patch: { subject: "now" } }));
    expect(api.sendDraft).not.toHaveBeenCalled();
    expect(store.getState().mail.compose).toMatchObject({ draftId: "d", status: "ready" });
  });

  it("takes a send time off a draft that was opened again", async () => {
    const store = makeStore();
    api.getDraft.mockResolvedValue({ id: "d9", subject: "old", hasAttachments: false });
    api.updateDraft.mockResolvedValue({});
    api.sendDraft.mockResolvedValue(undefined);
    await run(store, createComposeState({ mode: "draft", originalId: "d9" }));
    await run(store, sendCompose({ patch: { subject: "now" } }));
    expect(api.clearDeferredSendTime).toHaveBeenCalledWith("d9");
    expect(api.sendDraft).toHaveBeenCalledWith("d9");
  });

  it("sends an opened draft from a mailbox that knows no send time", async () => {
    const store = makeStore();
    api.getDraft.mockResolvedValue({ id: "d9", subject: "old", hasAttachments: false });
    api.updateDraft.mockResolvedValue({});
    api.sendDraft.mockResolvedValue(undefined);
    api.clearDeferredSendTime.mockRejectedValue(new ApiError("Property not supported", 400));
    await run(store, createComposeState({ mode: "draft", originalId: "d9" }));
    await run(store, sendCompose({ patch: { subject: "now" } }));
    expect(api.sendDraft).toHaveBeenCalledWith("d9");
    expect(store.getState().mail.compose).toBeNull();
  });

  it("asks for no send time to be removed from a draft written just now", async () => {
    const store = makeStore();
    await openNew(store);
    api.createDraft.mockResolvedValue({ id: "d" });
    api.updateDraft.mockResolvedValue({});
    api.sendDraft.mockResolvedValue(undefined);
    await run(store, saveDraft({ patch: { subject: "a" }, silent: true }));
    await run(store, sendCompose({ patch: { subject: "b" } }));
    expect(api.sendDraft).toHaveBeenCalledWith("d");
    expect(api.clearDeferredSendTime).not.toHaveBeenCalled();
  });

  it("keeps the draft when the mailbox rejects the send time", async () => {
    const store = makeStore();
    await openNew(store);
    api.createDraft.mockResolvedValue({ id: "d" });
    api.setDeferredSendTime.mockRejectedValue(new ApiError("Property not supported", 400));
    await run(store, sendCompose({ patch: { subject: "later" }, sendAt: "2030-01-01T08:00:00.000Z" }));
    expect(api.sendDraft).not.toHaveBeenCalled();
    expect(store.getState().mail.compose).toMatchObject({ draftId: "d", status: "ready" });
    expect(store.getState().mail.scheduleSendUnsupported).toBe(true);
  });

  it("reports a failed save only when asked to", async () => {
    const store = makeStore();
    await openNew(store);
    api.createDraft.mockRejectedValue(new Error("offline"));
    const alerts = () => store.getState().alerts;
    const before = JSON.stringify(alerts());
    const quiet = await run(store, saveDraft({ patch: { subject: "a" }, silent: true, quiet: true }));
    expect(saveDraft.rejected.match(quiet)).toBe(true);
    expect(JSON.stringify(alerts())).toBe(before);
    await run(store, saveDraft({ patch: { subject: "a" }, silent: true }));
    expect(JSON.stringify(alerts())).not.toBe(before);
    expect(store.getState().mail.compose?.status).toBe("ready");
  });

  it("ignores a reply that finishes after the compose was closed", async () => {
    const store = makeStore();
    let resolveReply: (m: Message) => void = () => undefined;
    api.createReply.mockReturnValue(new Promise(resolve => { resolveReply = resolve; }));
    api.deleteMessage.mockResolvedValue(undefined);
    const pending = run(store, createComposeState({ mode: "reply", originalId: "m1" }));
    expect(store.getState().mail.compose?.status).toBe("creating");
    store.dispatch(composeClosed());
    resolveReply({ id: "reply-draft" });
    await pending;
    expect(store.getState().mail.compose).toBeNull();
    expect(api.deleteMessage).toHaveBeenCalledWith("reply-draft", true);
  });
});

describe("folder changes", () => {
  it("reloads the tree after deleting a folder", async () => {
    const store = makeStore();
    folderApi.deleteMailFolder.mockResolvedValue(undefined);
    folderApi.getMailFolders.mockResolvedValue({ value: FOLDERS.filter(f => f.id !== "other"), count: 3 });
    await run(store, deleteFolder("other"));
    await vi.waitFor(() => expect(folderApi.getMailFolders).toHaveBeenCalledTimes(2));
    expect(folderApi.deleteMailFolder).toHaveBeenCalledWith("other");
    expect(store.getState().mail.folders.map(f => f.id)).not.toContain("other");
  });

  it("loads every branch that is not in the tree yet", async () => {
    const store = makeStore();
    const child = (id: string, parentFolderId: string, childFolderCount = 0): ExtendedMailFolder =>
      ({ id, displayName: id, parentFolderId, wellKnownName: "custom", childFolderCount });
    store.dispatch(loadFolders.fulfilled(FOLDERS.map(f => f.id === "other" ? { ...f, childFolders: undefined, childFolderCount: 1 } : f), "tree"));
    folderApi.getChildFolders.mockImplementation(async id => id === "other" ? [child("o1", "other", 1)] : id === "o1" ? [child("o2", "o1")] : []);
    await run(store, loadAllFolders());
    expect(folderApi.getChildFolders.mock.calls.map(c => c[0])).toEqual(["other", "o1"]);
    const other = store.getState().mail.folders.find(f => f.id === "other");
    expect(other?.childFolders?.[0].childFolders?.[0].id).toBe("o2");
    // Nothing is missing any more
    await run(store, loadAllFolders());
    expect(folderApi.getChildFolders).toHaveBeenCalledTimes(2);
  });
});

describe("pins", () => {
  it("fetches pinned messages of the folder that the first page lacks", async () => {
    const store = makeStore();
    store.dispatch(messagesReceived([msg("old", "inbox"), msg("x", "other")]));
    ["old", "x", "a"].forEach(id => store.dispatch(togglePinned(id)));
    api.getMessagesPage.mockResolvedValue({ value: [msg("a", "inbox"), msg("b", "inbox")], nextLink: "u?$skip=2", count: 40 });
    api.getMessagesById.mockResolvedValue({ old: msg("old", "inbox") });
    await run(store, loadMessages({ folderId: "inbox" }));
    // "a" is on the page, "x" is pinned in another folder
    expect(api.getMessagesById).toHaveBeenCalledWith(["old"]);
    expect(store.getState().mail.lists["folder:inbox"]).toMatchObject({ ids: ["a", "b"], pinnedIds: ["old"], total: 40 });
  });

  it("keeps a pin on a message that is moved or deleted and undone", async () => {
    const store = makeStore();
    loadList(store, "inbox", [msg("a", "inbox"), msg("b", "inbox")]);
    store.dispatch(togglePinned("a"));
    api.moveMessages.mockResolvedValue([{ id: "0", status: 201, body: msg("a2", "other") }]);
    await run(store, moveMessages({ ids: ["a"], destinationId: "other" }));
    expect(store.getState().mail.pinned).toEqual(["a2"]);
    expect(store.getState().mail.pinFolders).toEqual({ a2: "other" });

    api.deleteMessages.mockImplementation(async (ids, permanent) => ids.map((_id, i) => ({ id: String(i), status: permanent ? 204 : 201, body: permanent ? undefined : msg("a3", "deleted") })));
    await run(store, deleteMessages({ ids: ["a2"] }));
    expect(store.getState().mail.pinFolders).toEqual({ a3: "deleted" });
    await run(store, deleteMessages({ ids: ["a3"], permanent: true }));
    expect(store.getState().mail.pinned).toEqual([]);
  });
});

describe("classifyMessages", () => {
  const sender = { name: "News", address: "news@example.com" };

  it("takes reclassified rows out of the other tab and can remember the sender", async () => {
    const store = makeStore();
    const arg = { folderId: "inbox", inference: "focused" as const };
    store.dispatch(loadMessages.pending("r", arg));
    store.dispatch(loadMessages.fulfilled({
      key: "folder:inbox", total: 30, nextLink: "u?$skip=2",
      messages: [msg("a", "inbox", { inferenceClassification: "focused", from: { emailAddress: sender } }), msg("b", "inbox", { inferenceClassification: "focused" })],
    }, "r", arg));
    api.patchMessage.mockResolvedValue({ id: "a", inferenceClassification: "other" });
    await run(store, classifyMessages({ ids: ["a"], classifyAs: "other", always: true }));
    expect(api.patchMessage).toHaveBeenCalledWith({ id: "a" }, { inferenceClassification: "other" });
    expect(api.createInferenceOverride).toHaveBeenCalledWith(sender, "other");
    expect(store.getState().mail.lists["folder:inbox"]).toMatchObject({ ids: ["b"], total: 29, nextLink: "u?$skip=1" });
    expect(store.getState().mail.messages.a.inferenceClassification).toBe("other");
  });

  it("leaves the row where it is when the change fails", async () => {
    const store = makeStore();
    const arg = { folderId: "inbox", inference: "focused" as const };
    store.dispatch(loadMessages.pending("r", arg));
    store.dispatch(loadMessages.fulfilled({ key: "folder:inbox", messages: [msg("a", "inbox", { inferenceClassification: "focused" })] }, "r", arg));
    api.patchMessage.mockRejectedValue(new ApiError("offline", 0));
    await run(store, classifyMessages({ ids: ["a"], classifyAs: "other", always: true }));
    expect(store.getState().mail.lists["folder:inbox"].ids).toEqual(["a"]);
    expect(api.createInferenceOverride).not.toHaveBeenCalled();
  });
});

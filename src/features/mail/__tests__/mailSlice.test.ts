import { describe, expect, it } from "vitest";
import reducer, {
  adjustUnreadCount, buildListParams, canSortBy, categoryFilter, deleteFolder, effectiveSort, filterCategory, filterToOData, findFolder,
  isInDeletedItems, isInsideFolder, listKey, loadAllFolders, loadFolders, loadMessages, loadMoreMessages, matchesFilter, messagesReceived, messagesRemoved, messagesRestored, moveFavoriteFolder,
  moveFolder, reconcileFirstPage, ROOT_FOLDER, setListFilter, setListSort, setSelection, shiftNextLink, sortToOData, toggleFavoriteFolder,
  toggleFolderExpanded, toggleSelection, togglePinned, toMessagePatch,
} from "../mailSlice";
import { groupByCategories } from "../categories";
import { clampWidth, FOLDER_PANE_WIDTH, loadFolderSorts, loadPinned } from "../prefs";
import { makeSelectListMessages, selectFlatFolders } from "../selectors";
import type { RootState } from "../../../store";
import type { ExtendedMailFolder } from "../../../types/messages";

const folders: ExtendedMailFolder[] = [
  { id: "inbox-id", displayName: "Posteingang", wellKnownName: "inbox", childFolders: [{ id: "sub", displayName: "Sub", wellKnownName: "custom", childFolders: [] }] },
  { id: "custom-id", displayName: "Zeta", wellKnownName: "custom", childFolders: [] },
  { id: "drafts-id", displayName: "Entwürfe", wellKnownName: "drafts", childFolders: [] },
];

describe("mail helpers", () => {
  it("builds list keys", () => {
    expect(listKey("abc")).toBe("folder:abc");
    expect(listKey("abc", "hello")).toBe("search:abc:hello");
    expect(listKey(undefined, "hello")).toBe("search:all:hello");
  });

  it("translates filters and sorts to OData", () => {
    expect(filterToOData("all")).toBeUndefined();
    expect(filterToOData("unread")).toBe("isRead eq false");
    expect(filterToOData("flagged")).toBe("flag/flagStatus eq 'flagged'");
    expect(filterToOData("tome")).toBeUndefined();
    expect(filterToOData(categoryFilter("Bob's"))).toBe("categories/any(c:c eq 'Bob''s')");
    expect(filterToOData(categoryFilter("Work"), "focused")).toBe("inferenceClassification eq 'focused' and categories/any(c:c eq 'Work')");
    expect(sortToOData({ field: "from", direction: "asc" })).toBe("from/emailAddress/name asc");
    expect(sortToOData({ field: "receivedDateTime", direction: "desc" })).toBe("receivedDateTime desc");
  });

  it("checks filters locally", () => {
    expect(filterCategory(categoryFilter("Work"))).toBe("Work");
    expect(filterCategory("unread")).toBeUndefined();
    expect(matchesFilter("unread", { isRead: false })).toBe(true);
    expect(matchesFilter("unread", { isRead: true })).toBe(false);
    expect(matchesFilter("flagged", { flag: { flagStatus: "complete" } })).toBe(false);
    expect(matchesFilter("flagged", { flag: { flagStatus: "flagged" } })).toBe(true);
    expect(matchesFilter("attachments", { hasAttachments: true })).toBe(true);
    expect(matchesFilter(categoryFilter("Work"), { categories: ["Home", "Work"] })).toBe(true);
    expect(matchesFilter(categoryFilter("Work"), { categories: [] })).toBe(false);
  });

  it("knows what lies in Deleted Items", () => {
    const tree: ExtendedMailFolder[] = [...folders, { id: "del", wellKnownName: "deleteditems", childFolders: [
      { id: "old", wellKnownName: "custom", parentFolderId: "del", childFolders: [{ id: "older", wellKnownName: "custom", parentFolderId: "old", childFolders: [] }] },
    ] }];
    expect(isInDeletedItems(tree, "del")).toBe(true);
    expect(isInDeletedItems(tree, "older")).toBe(true);
    expect(isInDeletedItems(tree, "sub")).toBe(false);
    expect(isInDeletedItems(tree, undefined)).toBe(false);
    expect(isInDeletedItems(folders, "sub")).toBe(false);
  });

  it("finds folders recursively", () => {
    expect(findFolder(folders, "sub")?.displayName).toBe("Sub");
    expect(findFolder(folders, "nope")).toBeUndefined();
    expect(findFolder(folders, undefined)).toBeUndefined();
  });
});

describe("mail reducer", () => {
  const initial = reducer(undefined, { type: "init" });

  it("sorts well-known folders first and custom folders alphabetically", () => {
    const state = reducer(initial, loadFolders.fulfilled(folders, "req"));
    expect(state.folders.map(f => f.wellKnownName)).toEqual(["inbox", "drafts", "custom"]);
    expect(state.foldersLoaded).toBe(true);
  });

  it("stores list results and merges messages", () => {
    const arg = { folderId: "inbox-id" };
    let state = reducer(initial, loadMessages.pending("req", arg));
    expect(state.lists["folder:inbox-id"].loading).toBe(true);
    state = reducer(state, loadMessages.fulfilled({ key: "folder:inbox-id", messages: [{ id: "m1", subject: "a" }, { id: "m2", subject: "b" }], nextLink: "next", total: 2 }, "req", arg));
    expect(state.lists["folder:inbox-id"].ids).toEqual(["m1", "m2"]);
    expect(state.lists["folder:inbox-id"].nextLink).toBe("next");
    expect(state.messages.m1.subject).toBe("a");

    // A later slim update must not drop an already loaded body
    state = reducer(state, messagesReceived([{ id: "m1", body: { content: "<p>x</p>" } }]));
    state = reducer(state, messagesReceived([{ id: "m1", subject: "a2" }]));
    expect(state.messages.m1.body?.content).toBe("<p>x</p>");
    expect(state.messages.m1.subject).toBe("a2");

    state = reducer(state, messagesRemoved(["m1"]));
    expect(state.lists["folder:inbox-id"].ids).toEqual(["m2"]);
    expect(state.lists["folder:inbox-id"].total).toBe(1);
    expect(state.messages.m1).toBeUndefined();
  });

  it("ignores folder results that are older than a newer load or a local change", () => {
    const unread = (state: typeof initial) => state.folders.find(f => f.id === "custom-id")?.unreadItemCount;
    const withCount = (n: number) => folders.map(f => f.id === "custom-id" ? { ...f, unreadItemCount: n } : f);
    let state = reducer(initial, loadFolders.fulfilled(withCount(3), "r0"));
    state = reducer(state, loadFolders.pending("r1"));
    state = reducer(state, loadFolders.pending("r2"));
    state = reducer(state, loadFolders.fulfilled(withCount(2), "r2"));
    state = reducer(state, loadFolders.fulfilled(withCount(9), "r1"));
    expect(unread(state)).toBe(2);
    expect(state.foldersLoading).toBe(false);

    state = reducer(state, loadFolders.pending("r3"));
    state = reducer(state, adjustUnreadCount({ folderId: "custom-id", delta: -1 }));
    state = reducer(state, loadFolders.fulfilled(withCount(2), "r3"));
    expect(unread(state)).toBe(1);
  });

  it("keeps quiet when a refresh in the background fails", () => {
    let state = reducer(initial, loadFolders.fulfilled(folders, "r0"));
    state = reducer(state, loadFolders.pending("r1", { background: true }));
    state = reducer(state, loadFolders.rejected(null, "r1", { background: true }, "No connection"));
    expect(state.foldersError).toBeUndefined();
    expect(state.foldersLoading).toBe(false);
    state = reducer(state, loadFolders.pending("r2"));
    state = reducer(state, loadFolders.rejected(null, "r2", undefined, "No connection"));
    expect(state.foldersError).toBe("No connection");
  });

  it("shows no error for a list load that was cancelled", () => {
    const arg = { folderId: "inbox-id" };
    let state = reducer(initial, loadMessages.pending("r1", arg));
    state = reducer(state, { ...loadMessages.rejected(null, "r1", arg), meta: { arg, requestId: "r1", aborted: true } });
    expect(state.lists["folder:inbox-id"]).toMatchObject({ loading: false, loaded: false });
    expect(state.lists["folder:inbox-id"].error).toBeUndefined();
  });

  it("manages selection and pins", () => {
    let state = reducer(initial, setSelection(["a", "b"]));
    state = reducer(state, toggleSelection("a"));
    expect(state.selection).toEqual(["b"]);
    state = reducer(state, togglePinned("x"));
    expect(state.pinned).toContain("x");
    state = reducer(state, togglePinned("x"));
    expect(state.pinned).not.toContain("x");
  });
});

describe("list paging, filters and sorts", () => {
  const initial = reducer(undefined, { type: "init" });
  const arg = { folderId: "inbox-id" };

  it("combines the Focused Inbox tab with the user filter", () => {
    expect(filterToOData("unread", "focused")).toBe("inferenceClassification eq 'focused' and isRead eq false");
    expect(filterToOData("all", "other")).toBe("inferenceClassification eq 'other'");
  });

  it("falls back to the date sort Graph supports with a filter and stores it", () => {
    const from = { field: "from" as const, direction: "asc" as const };
    expect(buildListParams({ filter: "all", sort: from })).toEqual({ filter: undefined, orderby: "from/emailAddress/name asc" });
    expect(buildListParams({ filter: "unread", sort: from }).orderby).toBe("receivedDateTime desc");
    expect(effectiveSort({ filter: "all", inference: "focused", sort: from })).toEqual({ field: "receivedDateTime", direction: "desc" });
    expect(canSortBy({ filter: "flagged" }, "receivedDateTime")).toBe(true);

    let state = reducer(initial, loadMessages.pending("r", { ...arg, inference: "focused" }));
    state = reducer(state, setListSort({ key: "folder:inbox-id", sort: from }));
    expect(state.lists["folder:inbox-id"].sort.field).toBe("receivedDateTime");
    // A filter keeps the Focused tab
    state = reducer(state, loadMessages.pending("r2", { ...arg, filter: "unread" }));
    expect(state.lists["folder:inbox-id"]).toMatchObject({ filter: "unread", inference: "focused" });
    state = reducer(state, loadMessages.pending("r3", { ...arg, inference: null }));
    expect(state.lists["folder:inbox-id"].inference).toBeUndefined();
  });

  it("runs the To me filter as a recipient search, newest first", () => {
    const asc = { field: "receivedDateTime" as const, direction: "asc" as const };
    expect(buildListParams({ filter: "tome", inference: "focused", sort: asc }, "me@x.org"))
      .toEqual({ search: "to:me@x.org", filter: undefined, orderby: undefined });
    expect(effectiveSort({ filter: "tome", sort: asc })).toEqual({ field: "receivedDateTime", direction: "desc" });
  });

  it("keeps check marks of other lists and of rows that are still there on a reload", () => {
    let state = reducer(initial, loadMessages.pending("r", arg));
    state = reducer(state, loadMessages.fulfilled({ key: "folder:inbox-id", messages: [{ id: "a" }, { id: "b" }, { id: "c" }] }, "r", arg));
    state = reducer(state, setSelection(["a", "b"]));
    const other = { folderId: "custom-id" };
    state = reducer(state, loadMessages.pending("o", other));
    state = reducer(state, loadMessages.fulfilled({ key: "folder:custom-id", messages: [{ id: "x" }] }, "o", other));
    expect(state.selection).toEqual(["a", "b"]);
    state = reducer(state, loadMessages.pending("r2", { ...arg, force: true }));
    state = reducer(state, loadMessages.fulfilled({ key: "folder:inbox-id", messages: [{ id: "b" }, { id: "c" }] }, "r2", arg));
    expect(state.selection).toEqual(["b"]);
  });

  it("remembers the sort of a folder", () => {
    const sort = { field: "subject", direction: "asc" } as const;
    let state = reducer(initial, loadMessages.pending("r", arg));
    state = reducer(state, setListSort({ key: "folder:inbox-id", sort }));
    expect(state.folderSorts).toEqual({ "inbox-id": sort });
    expect(loadFolderSorts()).toEqual({ "inbox-id": sort });
    // A list opened later starts with it, unless the view can't be sorted that way
    const fresh = { ...initial, folderSorts: state.folderSorts };
    expect(reducer(fresh, loadMessages.pending("r", arg)).lists["folder:inbox-id"].sort).toEqual(sort);
    expect(reducer(fresh, loadMessages.pending("r", { ...arg, inference: "focused" })).lists["folder:inbox-id"].sort.field).toBe("receivedDateTime");
    expect(reducer(fresh, loadMessages.pending("r", { ...arg, search: "x" })).lists["search:inbox-id:x"].sort.field).toBe("receivedDateTime");
    state = reducer(state, setListSort({ key: "folder:inbox-id", sort: { field: "receivedDateTime", direction: "desc" } }));
    expect(state.folderSorts).toEqual({});
    window.localStorage.setItem("mail.folderSorts", JSON.stringify({ a: { field: "bogus", direction: "asc" }, b: sort, c: null }));
    expect(loadFolderSorts()).toEqual({ b: sort });
    window.localStorage.removeItem("mail.folderSorts");
  });

  it("drops the shown rows when the view changes, keeps them for a refresh", () => {
    const loaded = () => {
      let state = reducer(initial, loadMessages.pending("r", { ...arg, inference: "focused" }));
      state = reducer(state, loadMessages.fulfilled({ key: "folder:inbox-id", messages: [{ id: "a" }, { id: "b" }], nextLink: "n", total: 9 }, "r", arg));
      return reducer(state, setSelection(["a"]));
    };
    let state = reducer(loaded(), loadMessages.pending("r2", { ...arg, force: true }));
    expect(state.lists["folder:inbox-id"]).toMatchObject({ ids: ["a", "b"], loading: true });
    state = reducer(loaded(), loadMessages.pending("r2", { ...arg, inference: "other" }));
    expect(state.lists["folder:inbox-id"]).toMatchObject({ ids: [], nextLink: undefined, total: undefined, loading: true });
    expect(state.selection).toEqual([]);
    state = reducer(loaded(), setListFilter({ key: "folder:inbox-id", filter: "unread" }));
    expect(state.lists["folder:inbox-id"].ids).toEqual([]);
    state = reducer(loaded(), setListSort({ key: "folder:inbox-id", sort: { field: "receivedDateTime", direction: "asc" } }));
    expect(state.lists["folder:inbox-id"].ids).toEqual([]);
  });

  it("remembers a failed next page until the next attempt", () => {
    let state = reducer(initial, loadMessages.pending("r", arg));
    state = reducer(state, loadMessages.fulfilled({ key: "folder:inbox-id", messages: [{ id: "a" }], nextLink: "n" }, "r", arg));
    state = reducer(state, loadMoreMessages.pending("m", "folder:inbox-id"));
    state = reducer(state, loadMoreMessages.rejected(null, "m", "folder:inbox-id", "offline"));
    expect(state.lists["folder:inbox-id"]).toMatchObject({ loadingMore: false, loadMoreError: "offline", nextLink: "n" });
    state = reducer(state, loadMoreMessages.pending("m2", "folder:inbox-id"));
    expect(state.lists["folder:inbox-id"].loadMoreError).toBeUndefined();
  });

  it("merges a fresh first page into the loaded rows", () => {
    const next = "https://graph/messages?$top=3&$skip=6";
    // b was deleted, n is new; rows of later pages stay
    let list = { ids: ["a", "b", "c", "d", "e", "f"], nextLink: next };
    expect(reconcileFirstPage(list, ["n", "a", "c"], "page2")).toEqual(["b"]);
    expect(list).toEqual({ ids: ["n", "a", "c", "d", "e", "f"], nextLink: next });
    list = { ids: ["a", "b", "c", "d"], nextLink: next };
    expect(reconcileFirstPage(list, ["a", "d", "e"], "page2")).toEqual(["b", "c"]);
    expect(list).toEqual({ ids: ["a", "d", "e"], nextLink: "https://graph/messages?$top=3&$skip=5" });
    // The page is the whole folder
    list = { ids: ["a", "b", "c", "d"], nextLink: next };
    expect(reconcileFirstPage(list, ["a", "c"])).toEqual(["b", "d"]);
    expect(list).toEqual({ ids: ["a", "c"], nextLink: undefined });
    // Nothing in common: the old rows are on later pages, not gone
    list = { ids: ["a", "b"], nextLink: next };
    expect(reconcileFirstPage(list, ["x", "y"], "page2")).toEqual([]);
    expect(list).toEqual({ ids: ["x", "y"], nextLink: "page2" });
  });

  it("groups category changes by the resulting set", () => {
    const messages = [
      { id: "a", categories: ["Red"] }, { id: "b", categories: ["Red"] }, { id: "c", categories: [] }, { id: "d", categories: ["Red", "Blue"] },
    ];
    expect(groupByCategories(messages, "Blue", false)).toEqual([
      { ids: ["a", "b"], categories: ["Red", "Blue"] },
      { ids: ["c"], categories: ["Blue"] },
    ]);
    expect(groupByCategories(messages, "Red", true)).toEqual([
      { ids: ["a", "b"], categories: [] },
      { ids: ["d"], categories: ["Blue"] },
    ]);
  });

  it("shifts the $skip of the next page by removed and restored messages", () => {
    expect(shiftNextLink("https://x/messages?%24top=50&%24skip=50", -3)).toBe("https://x/messages?%24top=50&%24skip=47");
    expect(shiftNextLink("https://x/messages?$top=50&$skip=2", -5)).toBe("https://x/messages?$top=50&$skip=0");
    expect(shiftNextLink("https://x/messages?$skiptoken=abc", -1)).toBe("https://x/messages?$skiptoken=abc");

    let state = reducer(initial, loadMessages.pending("req", arg));
    state = reducer(state, loadMessages.fulfilled({ key: "folder:inbox-id", messages: [{ id: "a" }, { id: "b" }], nextLink: "u?$top=2&$skip=2" }, "req", arg));
    state = reducer(state, messagesRemoved(["a"]));
    expect(state.lists["folder:inbox-id"].nextLink).toBe("u?$top=2&$skip=1");
    state = reducer(state, messagesRestored({ messages: [{ id: "a" }], lists: [{ key: "folder:inbox-id", ids: ["a", "b"], requestId: "req" }] }));
    expect(state.lists["folder:inbox-id"].nextLink).toBe("u?$top=2&$skip=2");
    expect(state.removedIds).not.toContain("a");
  });

  it("corrects the next page for removals while a page was loading and drops removed messages", () => {
    let state = reducer(initial, loadMessages.pending("req", arg));
    state = reducer(state, loadMessages.fulfilled({ key: "folder:inbox-id", messages: [{ id: "a" }, { id: "b" }], nextLink: "u?$skip=2" }, "req", arg));
    state = reducer(state, loadMoreMessages.pending("more", "folder:inbox-id"));
    state = reducer(state, messagesRemoved(["a", "c"]));
    state = reducer(state, loadMoreMessages.fulfilled(
      { key: "folder:inbox-id", messages: [{ id: "c" }, { id: "d" }], nextLink: "u?$skip=4", requested: "u?$skip=2", requestId: "req" }, "more", "folder:inbox-id"));
    expect(state.lists["folder:inbox-id"].ids).toEqual(["b", "d"]);
    expect(state.lists["folder:inbox-id"].nextLink).toBe("u?$skip=3");
  });

  it("detects folders inside another folder", () => {
    const tree: ExtendedMailFolder[] = [
      { id: "del", wellKnownName: "deleteditems", childFolders: [{ id: "x", parentFolderId: "del", wellKnownName: "custom", childFolders: [{ id: "y", parentFolderId: "x", wellKnownName: "custom" }] }] },
      { id: "z", wellKnownName: "custom", parentFolderId: "root" },
    ];
    expect(isInsideFolder(tree, findFolder(tree, "y"), "del")).toBe(true);
    expect(isInsideFolder(tree, findFolder(tree, "z"), "del")).toBe(false);
  });
});

describe("folder tree changes", () => {
  const tree: ExtendedMailFolder[] = [
    { id: "inbox-id", displayName: "Inbox", wellKnownName: "inbox", childFolderCount: 0, childFolders: [] },
    { id: "a", displayName: "A", wellKnownName: "custom", childFolderCount: 1, childFolders: [
      { id: "a1", displayName: "A1", parentFolderId: "a", wellKnownName: "custom", childFolderCount: 1, childFolders: [
        { id: "a2", displayName: "A2", parentFolderId: "a1", wellKnownName: "custom" },
      ] },
    ] },
    { id: "b", displayName: "B", wellKnownName: "custom", childFolderCount: 2 },
  ];
  const loaded = reducer(reducer(undefined, { type: "init" }), loadFolders.fulfilled(tree, "req"));

  it("forgets a deleted folder and its subfolders everywhere", () => {
    let state = ["a1", "a2", "b"].reduce((st, id) => reducer(st, toggleFavoriteFolder(id)), loaded);
    state = ["a", "a1"].reduce((st, id) => reducer(st, toggleFolderExpanded(id)), state);
    state = reducer(state, deleteFolder.fulfilled("a1", "req", "a1"));
    expect(findFolder(state.folders, "a1")).toBeUndefined();
    expect(findFolder(state.folders, "a")?.childFolderCount).toBe(0);
    expect(state.favoriteFolders).toEqual(["b"]);
    expect(state.expandedFolders).toEqual(["a"]);
    expect(JSON.parse(window.localStorage.getItem("mail.favoriteFolders")!)).toEqual(["b"]);
    expect(JSON.parse(window.localStorage.getItem("mail.expandedFolders")!)).toEqual(["a"]);
  });

  it("moves a folder below another one and to the top level", () => {
    let state = reducer(loaded, moveFolder.fulfilled({ id: "a1", parentFolderId: "inbox-id" }, "req", { id: "a1", destinationId: "inbox-id" }));
    expect(findFolder(state.folders, "a")).toMatchObject({ childFolderCount: 0, childFolders: [] });
    expect(findFolder(state.folders, "inbox-id")).toMatchObject({ childFolderCount: 1, childFolders: [{ id: "a1", parentFolderId: "inbox-id" }] });
    expect(findFolder(state.folders, "a2")).toBeDefined();

    // The target's subfolders were never loaded, the list stays unknown
    state = reducer(state, moveFolder.fulfilled({}, "req", { id: "a1", destinationId: "b" }));
    expect(findFolder(state.folders, "b")).toMatchObject({ childFolderCount: 3 });
    expect(findFolder(state.folders, "b")?.childFolders).toBeUndefined();

    state = reducer(loaded, moveFolder.fulfilled({ id: "a1", parentFolderId: "root" }, "req", { id: "a1", destinationId: ROOT_FOLDER }));
    expect(state.folders.map(f => f.id)).toEqual(["inbox-id", "a", "a1", "b"]);
  });

  it("adds branches loaded for the folder picker and lists them with their path", () => {
    const b1: ExtendedMailFolder = { id: "b1", displayName: "B1", parentFolderId: "b", wellKnownName: "custom", childFolderCount: 1 };
    const b2: ExtendedMailFolder = { id: "b2", displayName: "B2", parentFolderId: "b1", wellKnownName: "custom" };
    const state = reducer(loaded, loadAllFolders.fulfilled({ b: [b1], b1: [b2] }, "req"));
    expect(findFolder(state.folders, "b2")?.parentFolderId).toBe("b1");
    const flat = selectFlatFolders({ mail: state } as RootState);
    expect(flat.find(f => f.id === "b2")).toMatchObject({ depth: 2, ancestors: [{ id: "b" }, { id: "b1" }] });
  });

  it("reorders favorites", () => {
    let state = ["a", "b", "inbox-id"].reduce((st, id) => reducer(st, toggleFavoriteFolder(id)), loaded);
    state = reducer(state, moveFavoriteFolder({ id: "inbox-id", beforeId: "a" }));
    expect(state.favoriteFolders).toEqual(["inbox-id", "a", "b"]);
    state = reducer(state, moveFavoriteFolder({ id: "inbox-id" }));
    expect(state.favoriteFolders).toEqual(["a", "b", "inbox-id"]);
    expect(JSON.parse(window.localStorage.getItem("mail.favoriteFolders")!)).toEqual(["a", "b", "inbox-id"]);
  });
});

describe("pinned messages", () => {
  const arg = { folderId: "inbox-id" };
  const key = "folder:inbox-id";
  const initial = reducer(undefined, { type: "init" });
  const shown = (state: typeof initial) => makeSelectListMessages(key)({ mail: state } as RootState).map(m => m.id);

  it("remembers the folder of a pin and reads the old id-only format", () => {
    let state = reducer(initial, messagesReceived([{ id: "m1", parentFolderId: "inbox-id" }]));
    state = reducer(state, togglePinned("m1"));
    expect(loadPinned()).toEqual([{ id: "m1", folderId: "inbox-id" }]);
    state = reducer(state, togglePinned("m1"));
    expect(state.pinFolders).toEqual({});
    window.localStorage.setItem("pinnedMsgs", JSON.stringify(["old", { id: "new", folderId: "f" }, 5]));
    expect(loadPinned()).toEqual([{ id: "old" }, { id: "new", folderId: "f" }]);
  });

  it("shows pinned messages from later pages on top and forgets deleted ones", () => {
    let state = ["far", "gone", "elsewhere"].reduce((st, id) => reducer(st, togglePinned(id)), initial);
    state = reducer(state, loadMessages.pending("req", arg));
    state = reducer(state, loadMessages.fulfilled({
      key, messages: [{ id: "a" }, { id: "b" }], nextLink: "u?$skip=2", total: 9,
      pins: { far: { id: "far", parentFolderId: "inbox-id" }, gone: null, elsewhere: { id: "elsewhere", parentFolderId: "archive" } },
    }, "req", arg));
    expect(state.lists[key].ids).toEqual(["a", "b"]);
    expect(shown(state)).toEqual(["far", "a", "b"]);
    expect(state.pinned).toEqual(["far", "elsewhere"]);
    expect(state.pinFolders).toEqual({ far: "inbox-id", elsewhere: "archive" });

    // The row may arrive with a later page as well
    state = reducer(state, loadMoreMessages.pending("more", key));
    state = reducer(state, loadMoreMessages.fulfilled({ key, messages: [{ id: "far" }], requested: "u?$skip=2", requestId: "req" }, "more", key));
    expect(shown(state)).toEqual(["far", "a", "b"]);

    state = reducer(state, togglePinned("far"));
    expect(shown(state)).toEqual(["a", "b", "far"]);
  });

  it("removes a pinned row outside the loaded pages without moving the next page", () => {
    let state = reducer(initial, togglePinned("far"));
    state = reducer(state, loadMessages.pending("req", arg));
    state = reducer(state, loadMessages.fulfilled({
      key, messages: [{ id: "a" }], nextLink: "u?$skip=1", total: 5, pins: { far: { id: "far", parentFolderId: "inbox-id" } },
    }, "req", arg));
    const far = state.messages.far;
    const snapshot = [{ key, ids: ["a"], pinnedIds: ["far"], requestId: "req" }];
    state = reducer(state, messagesRemoved(["far"]));
    expect(shown(state)).toEqual(["a"]);
    expect(state.lists[key]).toMatchObject({ total: 4, nextLink: "u?$skip=1" });
    state = reducer(state, messagesRestored({ messages: [far], lists: snapshot }));
    expect(shown(state)).toEqual(["far", "a"]);
    expect(state.lists[key].total).toBe(5);
  });
});

describe("pane widths", () => {
  it("keeps widths inside the limits", () => {
    expect(clampWidth(10, FOLDER_PANE_WIDTH)).toBe(FOLDER_PANE_WIDTH.min);
    expect(clampWidth(5000, FOLDER_PANE_WIDTH)).toBe(FOLDER_PANE_WIDTH.max);
    expect(clampWidth(250.4, FOLDER_PANE_WIDTH)).toBe(250);
    expect(clampWidth(NaN, FOLDER_PANE_WIDTH)).toBe(FOLDER_PANE_WIDTH.min);
  });
});

describe("folder order and message patches", () => {
  it("lists the well-known folders in pane order ahead of custom ones", () => {
    const mixed: ExtendedMailFolder[] = [
      { id: "o", displayName: "Outbox", wellKnownName: "outbox" },
      { id: "z", displayName: "Alpha", wellKnownName: "custom" },
      { id: "s", displayName: "Scheduled", wellKnownName: "scheduled" },
      { id: "c", displayName: "Conversation History", wellKnownName: "conversationhistory" },
      { id: "a", displayName: "Archive", wellKnownName: "archive" },
      { id: "i", displayName: "Inbox", wellKnownName: "inbox" },
    ];
    const state = reducer(reducer(undefined, { type: "init" }), loadFolders.fulfilled(mixed, "req"));
    expect(state.folders.map(f => f.id)).toEqual(["i", "a", "c", "s", "o", "z"]);
  });

  it("maps reply-to, plain text and sensitivity to the message", () => {
    const replyTo = [{ emailAddress: { address: "team@example.com" } }];
    expect(toMessagePatch({ replyTo, body: "<p>Hi</p><ul><li>a</li><li>b</li></ul>", plainText: true, sensitivity: "private" })).toEqual({
      replyTo,
      body: { contentType: "text", content: "Hi\na\nb" },
      singleValueExtendedProperties: [{ id: "Integer 0x0036", value: "2" }],
    });
    expect(toMessagePatch({ body: "<p>Hi</p>", sensitivity: "normal" }, true)).toEqual({ body: { contentType: "html", content: "<p>Hi</p>" } });
    expect(toMessagePatch({ sensitivity: "normal" })).toEqual({ singleValueExtendedProperties: [{ id: "Integer 0x0036", value: "0" }] });
  });
});

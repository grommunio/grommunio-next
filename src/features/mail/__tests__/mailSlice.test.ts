import { describe, expect, it } from "vitest";
import reducer, {
  adjustUnreadCount, buildListParams, canSortBy, effectiveSort, filterToOData, findFolder, isInsideFolder, listKey, loadFolders, loadMessages,
  loadMoreMessages, messagesReceived, messagesRemoved, messagesRestored, reconcileFirstPage, setListFilter, setListSort, setSelection,
  shiftNextLink, sortToOData, toggleSelection, togglePinned,
} from "../mailSlice";
import { groupByCategories } from "../categories";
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
    expect(sortToOData({ field: "from", direction: "asc" })).toBe("from/emailAddress/name asc");
    expect(sortToOData({ field: "receivedDateTime", direction: "desc" })).toBe("receivedDateTime desc");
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

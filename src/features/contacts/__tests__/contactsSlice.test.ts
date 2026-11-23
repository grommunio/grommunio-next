import { describe, expect, it, vi } from "vitest";
import reducer, {
  categorizeContacts, createContact, createContactFolder, deleteContactFolder, deleteContacts, loadAllContacts, loadContactFolders, loadContactPhoto, loadContacts, mergeDuplicates, moveContacts,
  setContactsFavorite, updateContact,
} from "../contactsSlice";
import { isFavorite } from "../contactUtils";
import * as api from "../../../api/contacts";

vi.mock("../../../api/contacts", async () => ({
  ...await vi.importActual<typeof import("../../../api/contacts")>("../../../api/contacts"),
  getContactFolders: vi.fn(async () => [{ id: "f1", displayName: "F1" }]),
  getContactsOfFolders: vi.fn(async () => [{ id: "c1", displayName: "A" }, { id: "c2", displayName: "B", parentFolderId: "f1" }]),
  getContacts: vi.fn(async () => [{ id: "c2", displayName: "B", parentFolderId: "f1" }]),
  patchContactFavorite: vi.fn(async () => undefined),
  patchContactsBulk: vi.fn(async (patches: object[]) => ({ ok: patches, failed: 0 })),
  moveContact: vi.fn(),
  copyContact: vi.fn(),
  postContact: vi.fn(async (contact: object) => ({ ...contact, id: "new" })),
  patchContact: vi.fn(async (contact: object) => contact),
  putContactPhoto: vi.fn(async () => { throw new Error("too large"); }),
  deleteContactsBulk: vi.fn(),
  deleteContactFolder: vi.fn(),
  getContactPhoto: vi.fn(),
  getContactPhotoBlob: vi.fn(async () => null),
}));

vi.mock("../photo", () => ({ preparePhoto: vi.fn(async (file: Blob) => file) }));

function harness(contacts: any) {
  let state = { contacts } as any;
  const actions: any[] = [];
  const dispatch: any = vi.fn((action: any) => {
    if (typeof action === "function") return action(dispatch, () => state, undefined);
    actions.push(action);
    if (action?.type) state = { contacts: reducer(state.contacts, action) };
    return action;
  });
  return { dispatch, getState: () => state, actions };
}
const alerts = (actions: any[]) => actions.filter(a => a.type === "alerts/pushAlert").map(a => a.payload);

describe("contacts reducer", () => {
  const initial = reducer(undefined, { type: "init" });

  it("loads All contacts from every folder", async () => {
    let state = { contacts: initial } as any;
    const dispatch = vi.fn((action: any) => { if (action?.type) state = { contacts: reducer(state.contacts, action) }; return action; });
    await loadContacts({ folderId: "all" })(dispatch as any, () => state, undefined);
    expect(api.getContactsOfFolders).toHaveBeenCalledWith(["f1"]);
    expect(api.getContacts).not.toHaveBeenCalled();
    expect(state.contacts.lists["all"].ids).toEqual(["c1", "c2"]);
    expect(state.contacts.lists["all"].total).toBe(2);
  });

  it("adds contacts created in any folder to All contacts", () => {
    let state = reducer(initial, loadContacts.fulfilled({ key: "all", contacts: [{ id: "c1", displayName: "B" }], total: 1 }, "r", { folderId: "all" }));
    state = reducer(state, loadContacts.pending("r", { folderId: "all" }));
    state = reducer(state, loadContacts.fulfilled({ key: "all", contacts: [{ id: "c1", displayName: "B" }], total: 1 }, "r", { folderId: "all" }));
    state = reducer(state, createContact.fulfilled({ contact: { id: "c0", displayName: "A" }, folderId: "f1" }, "r", { contact: {}, folderId: "f1" }));
    expect(state.lists["all"].ids).toEqual(["c0", "c1"]);
  });

  it("loads a folder completely", async () => {
    const { dispatch, getState } = harness(initial);
    await loadContacts({ folderId: "f1" })(dispatch, getState, undefined);
    expect(api.getContacts).toHaveBeenCalledWith("f1");
    expect(getState().contacts.lists.f1).toMatchObject({ ids: ["c2"], total: 1, loaded: true });
  });

  it("lists a contact created without a folder under the default folder", () => {
    let state = reducer(initial, loadContacts.pending("r", { folderId: "contacts" }));
    state = reducer(state, loadContacts.pending("r", { folderId: "f1" }));
    state = reducer(state, createContact.fulfilled({ contact: { id: "c0", displayName: "A" }, folderId: "contacts" }, "r", { contact: {} }));
    expect(state.lists.contacts.ids).toEqual(["c0"]);
    expect(state.lists.f1.ids).toEqual([]);
  });

  it("keeps the parent of a new subfolder", () => {
    const state = reducer(initial, createContactFolder.fulfilled({ id: "f2", displayName: "Sub" }, "r", { displayName: "Sub", parentFolderId: "f1" }));
    expect(state.folders).toEqual([{ id: "f2", displayName: "Sub", parentFolderId: "f1" }]);
  });

  it("marks and unmarks favourites", async () => {
    const { dispatch, getState } = harness({ ...initial, contacts: { c1: { id: "c1" } } });
    await setContactsFavorite({ ids: ["c1"], favorite: true })(dispatch, getState, undefined);
    expect(api.patchContactFavorite).toHaveBeenCalledWith("c1", true);
    expect(isFavorite(getState().contacts.contacts.c1)).toBe(true);
    await setContactsFavorite({ ids: ["c1"], favorite: false })(dispatch, getState, undefined);
    expect(isFavorite(getState().contacts.contacts.c1)).toBe(false);
  });

  it("only patches the contacts whose categories change", async () => {
    const { dispatch, getState } = harness({ ...initial, contacts: { c1: { id: "c1", categories: ["Red"] }, c2: { id: "c2", categories: ["Blue"] } } });
    await categorizeContacts({ ids: ["c1", "c2"], category: "Red", add: true })(dispatch, getState, undefined);
    expect(api.patchContactsBulk).toHaveBeenCalledWith([{ id: "c2", categories: ["Blue", "Red"] }]);
    expect(getState().contacts.contacts.c2.categories).toEqual(["Blue", "Red"]);
    await categorizeContacts({ ids: ["c1", "c2"], category: "Red", add: false })(dispatch, getState, undefined);
    expect(getState().contacts.contacts.c1.categories).toEqual([]);
    expect(getState().contacts.contacts.c2.categories).toEqual(["Blue"]);
  });

  it("replaces moved contacts by their new copies and keeps the ones that failed", async () => {
    vi.mocked(api.moveContact).mockImplementation(async id => {
      if (id === "c2") throw new Error("busy");
      return { id: "n1", displayName: "A", parentFolderId: "f1" };
    });
    let contacts = reducer(initial, loadContacts.pending("r", { folderId: "all" }));
    contacts = reducer(contacts, loadContacts.fulfilled({ key: "all", contacts: [{ id: "c1", displayName: "A" }, { id: "c2", displayName: "B" }], total: 2 }, "r", { folderId: "all" }));
    contacts = reducer(contacts, loadContacts.pending("r", { folderId: "f1" }));
    contacts = reducer(contacts, loadContacts.fulfilled({ key: "f1", contacts: [], total: 0 }, "r", { folderId: "f1" }));
    const { dispatch, getState, actions } = harness({ ...contacts, selection: ["c1", "c2"] });
    await moveContacts({ ids: ["c1", "c2"], folderId: "f1" })(dispatch, getState, undefined);
    expect(getState().contacts.lists.all.ids).toEqual(["n1", "c2"]);
    expect(getState().contacts.lists.f1).toMatchObject({ ids: ["n1"], total: 1 });
    expect(getState().contacts.contacts.c1).toBeUndefined();
    expect(getState().contacts.selection).toEqual(["c2"]);
    expect(alerts(actions)).toMatchObject([{ severity: "warning", params: { count: 1, failed: 1 } }]);
  });

  it("keeps the originals when contacts are copied", async () => {
    vi.mocked(api.copyContact).mockResolvedValueOnce({ id: "n2", displayName: "A" });
    let contacts = reducer(initial, loadContacts.pending("r", { folderId: "all" }));
    contacts = reducer(contacts, loadContacts.fulfilled({ key: "all", contacts: [{ id: "c1", displayName: "A" }], total: 1 }, "r", { folderId: "all" }));
    const { dispatch, getState } = harness(contacts);
    await moveContacts({ ids: ["c1"], folderId: "contacts", copy: true })(dispatch, getState, undefined);
    expect(getState().contacts.lists.all.ids).toEqual(["c1", "n2"]);
  });

  it("removes a deleted folder, its subfolders and their contacts", () => {
    let state = reducer(initial, loadContactFolders.fulfilled([
      { id: "f1", displayName: "F1" }, { id: "f2", displayName: "F2", parentFolderId: "f1" }, { id: "f3", displayName: "F3" },
    ], "r"));
    state = reducer(state, loadContacts.pending("r", { folderId: "all" }));
    state = reducer(state, loadContacts.fulfilled({ key: "all", contacts: [{ id: "a", parentFolderId: "f2" }, { id: "b", parentFolderId: "f3" }], total: 2 }, "r", { folderId: "all" }));
    state = reducer(state, deleteContactFolder.fulfilled("f1", "r", "f1"));
    expect(state.folders.map(f => f.id)).toEqual(["f3"]);
    expect(state.lists["all"].ids).toEqual(["b"]);
    expect(state.lists["all"].total).toBe(1);
    expect(Object.keys(state.contacts)).toEqual(["b"]);
  });

  it("frees the photos of a deleted folder's contacts", async () => {
    const revoke = vi.fn();
    URL.revokeObjectURL = revoke;
    vi.mocked(api.deleteContactFolder).mockResolvedValueOnce(undefined);
    const { dispatch, getState } = harness({
      ...initial, folders: [{ id: "f1" }, { id: "f2", parentFolderId: "f1" }],
      contacts: { a: { id: "a", parentFolderId: "f2" }, b: { id: "b", parentFolderId: "x" } }, photos: { a: "blob:a", b: "blob:b" }, selection: ["a"],
    });
    await deleteContactFolder("f1")(dispatch, getState, undefined);
    expect(revoke.mock.calls).toEqual([["blob:a"]]);
    expect(getState().contacts.contacts).toEqual({ b: { id: "b", parentFolderId: "x" } });
    expect(getState().contacts.photos).toEqual({ b: "blob:b" });
    expect(getState().contacts.selection).toEqual([]);
  });

  it("loads the address book once, however many ask for it", async () => {
    vi.mocked(api.getContactsOfFolders).mockClear();
    const { dispatch, getState } = harness({ ...initial, foldersLoaded: true });
    await Promise.all([loadAllContacts()(dispatch, getState, undefined), loadAllContacts()(dispatch, getState, undefined)]);
    expect(api.getContactsOfFolders).toHaveBeenCalledTimes(1);
    expect(getState().contacts.allLoaded).toBe(true);
    expect(getState().contacts.allLoading).toBe(false);
  });

  it("marks the address book as loaded with All contacts", () => {
    let state = reducer(initial, loadContacts.pending("r", { folderId: "all" }));
    state = reducer(state, loadContacts.fulfilled({ key: "all", contacts: [], total: 0 }, "r", { folderId: "all" }));
    expect(state.allLoaded).toBe(true);
  });

  it("keeps a created contact when its photo upload fails", async () => {
    const { dispatch, getState, actions } = harness(initial);
    const result = await createContact({ contact: { displayName: "A" }, photo: new File(["x"], "a.png", { type: "image/png" }) })(dispatch, getState, undefined);
    expect(createContact.fulfilled.match(result)).toBe(true);
    expect(getState().contacts.contacts.new.displayName).toBe("A");
    expect(alerts(actions)).toMatchObject([{ severity: "warning" }]);
  });

  it("keeps an update when its photo upload fails", async () => {
    const { dispatch, getState, actions } = harness({ ...initial, contacts: { c1: { id: "c1", displayName: "A" } } });
    const result = await updateContact({ contact: { id: "c1", displayName: "B" }, photo: new File(["x"], "a.png", { type: "image/png" }) })(dispatch, getState, undefined);
    expect(updateContact.fulfilled.match(result)).toBe(true);
    expect(getState().contacts.contacts.c1.displayName).toBe("B");
    expect(alerts(actions)).toMatchObject([{ severity: "warning" }]);
  });

  it("removes the contacts that were deleted when others fail", async () => {
    vi.mocked(api.deleteContactsBulk).mockResolvedValueOnce({ ok: ["c1"], failed: 1, error: "busy" });
    let contacts = reducer(initial, loadContacts.pending("r", { folderId: "all" }));
    contacts = reducer(contacts, loadContacts.fulfilled({ key: "all", contacts: [{ id: "c1" }, { id: "c2" }], total: 2 }, "r", { folderId: "all" }));
    const { dispatch, getState, actions } = harness({ ...contacts, selection: ["c1", "c2"] });
    const result = await deleteContacts(["c1", "c2"])(dispatch, getState, undefined);
    expect(result.payload).toEqual(["c1"]);
    expect(getState().contacts.lists.all.ids).toEqual(["c2"]);
    expect(getState().contacts.lists.all.total).toBe(1);
    expect(getState().contacts.selection).toEqual(["c2"]);
    expect(alerts(actions)).toMatchObject([{ severity: "warning", params: { count: 1, failed: 1 } }]);
  });

  it("rejects a delete that removed nothing", async () => {
    vi.mocked(api.deleteContactsBulk).mockResolvedValueOnce({ ok: [], failed: 1, error: "busy" });
    const { dispatch, getState } = harness(initial);
    const result = await deleteContacts(["c1"])(dispatch, getState, undefined);
    expect(deleteContacts.rejected.match(result)).toBe(true);
  });

  it("remembers a missing photo but not a failed request", async () => {
    const { dispatch, getState } = harness(initial);
    vi.mocked(api.getContactPhoto).mockRejectedValueOnce(new Error("throttled"));
    await loadContactPhoto("c1")(dispatch, getState, undefined);
    expect(getState().contacts.photos.c1).toBeUndefined();
    vi.mocked(api.getContactPhoto).mockResolvedValueOnce(null);
    await loadContactPhoto("c1")(dispatch, getState, undefined);
    expect(getState().contacts.photos.c1).toBeNull();
  });
});

describe("merging duplicates", () => {
  const loaded = () => reducer(reducer(reducer(undefined, { type: "init" }), loadContacts.pending("r", { folderId: "all" })), loadContacts.fulfilled({
    key: "all", total: 3,
    contacts: [{ id: "a", displayName: "Ann" }, { id: "b", displayName: "Ann", companyName: "Example" }, { id: "c", displayName: "Bob" }],
  }, "r", { folderId: "all" }));

  it("patches the kept contact before the others are deleted", async () => {
    vi.mocked(api.patchContact).mockClear();
    vi.mocked(api.deleteContactsBulk).mockResolvedValueOnce({ ok: ["b"], failed: 0 });
    const { dispatch, getState, actions } = harness(loaded());
    await mergeDuplicates([{ keep: "a", remove: ["b"] }])(dispatch, getState, undefined);
    expect(api.patchContact).toHaveBeenCalledWith({ id: "a", companyName: "Example" });
    expect(api.deleteContactsBulk).toHaveBeenCalledWith(["b"]);
    expect(getState().contacts.lists.all.ids).toEqual(["a", "c"]);
    expect(getState().contacts.contacts.a.companyName).toBe("Example");
    expect(alerts(actions)[0]).toMatchObject({ message: "{{count}} duplicates merged", severity: "success" });
  });

  it("keeps every contact when the update fails", async () => {
    vi.mocked(api.patchContact).mockRejectedValueOnce(new Error("denied"));
    vi.mocked(api.deleteContactsBulk).mockClear();
    const { dispatch, getState, actions } = harness(loaded());
    await mergeDuplicates([{ keep: "a", remove: ["b"] }])(dispatch, getState, undefined);
    expect(api.deleteContactsBulk).not.toHaveBeenCalled();
    expect(getState().contacts.lists.all.ids).toEqual(["a", "b", "c"]);
    expect(alerts(actions)[0]).toMatchObject({ message: "denied", severity: "error" });
  });
});

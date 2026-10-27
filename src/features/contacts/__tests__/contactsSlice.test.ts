import { describe, expect, it, vi } from "vitest";
import reducer, { createContact, deleteContactFolder, deleteContacts, loadContactFolders, loadContactPhoto, loadContacts, updateContact } from "../contactsSlice";
import * as api from "../../../api/contacts";

vi.mock("../../../api/contacts", () => ({
  getContactFolders: vi.fn(async () => [{ id: "f1", displayName: "F1" }]),
  getContactsOfFolders: vi.fn(async () => [{ id: "c1", displayName: "A" }, { id: "c2", displayName: "B", parentFolderId: "f1" }]),
  getContactsPage: vi.fn(),
  postContact: vi.fn(async (contact: object) => ({ ...contact, id: "new" })),
  patchContact: vi.fn(async (contact: object) => contact),
  putContactPhoto: vi.fn(async () => { throw new Error("too large"); }),
  deleteContactsBulk: vi.fn(),
  getContactPhoto: vi.fn(),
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
    expect(api.getContactsPage).not.toHaveBeenCalled();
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

import { describe, expect, it } from "vitest";
import type { Contact } from "microsoft-graph";
import {
  birthdayDate, birthdayValue, buildContactPayload, categoryView, contactFromAddress, ContactDraft, findDuplicates, folderWithDescendants, formatBirthday, isFavorite, listName, matchesContact,
  mergeContacts, orderFolders,
  parseView, rangeBetween, recipientsOf, runLimited, sectionOf, sortContacts, splitDuplicates,
} from "../contactUtils";
import { FAVORITE_PROPERTY } from "../../../api/contacts";

const draft = (c: Partial<ContactDraft> = {}): ContactDraft => ({
  givenName: "", surname: "", displayName: "", jobTitle: "", personalNotes: "",
  emailAddresses: [{ address: "" }], businessPhones: [""], homePhones: [""],
  businessAddress: { street: "", city: "", state: "", postalCode: "", countryOrRegion: "" },
  homeAddress: { street: "", city: "", state: "", postalCode: "", countryOrRegion: "" },
  categories: [],
  ...c,
});

describe("buildContactPayload", () => {
  it("omits blanks on create and never sends read-only properties", () => {
    const payload = buildContactPayload(draft({ givenName: "Alice", surname: "Example", id: "x", parentFolderId: "f", lastModifiedDateTime: "2024-01-01" } as Partial<ContactDraft>));
    expect(payload).toEqual({ givenName: "Alice", surname: "Example", displayName: "Alice Example" });
  });

  it("sends null/[] for fields cleared on update and only changed fields", () => {
    const original: Contact = {
      id: "1", displayName: "Alice", givenName: "Alice", jobTitle: "CEO", birthday: "1990-05-04T00:00:00Z",
      businessPhones: ["+1"], homePhones: [], emailAddresses: [{ address: "a@x.org", name: "Alice" }],
      businessAddress: { city: "Vienna" }, homeAddress: {}, categories: [], parentFolderId: "f",
    };
    const payload = buildContactPayload(draft({
      ...original, jobTitle: "", birthday: null, businessPhones: [""], homePhones: [""],
      emailAddresses: [{ address: "a@x.org", name: "Alice" }],
      businessAddress: { street: "", city: "", state: "", postalCode: "", countryOrRegion: "" },
      homeAddress: { street: "", city: "", state: "", postalCode: "", countryOrRegion: "" },
    }), original);
    expect(payload).toEqual({ jobTitle: null, birthday: null, businessPhones: [], businessAddress: null });
  });

  it("lets fileAs and the address labels follow a rename", () => {
    const original: Contact = {
      id: "1", displayName: "Alice Old", givenName: "Alice", surname: "Old", fileAs: "Old, Alice",
      emailAddresses: [{ address: "a@x.org", name: "Alice Old" }, { address: "b@x.org", name: "Work" }],
    };
    const payload = buildContactPayload(draft({ ...original, surname: "New", displayName: "Alice New" } as Partial<ContactDraft>), original);
    expect(payload).toEqual({
      surname: "New", displayName: "Alice New", fileAs: "New, Alice",
      emailAddresses: [{ address: "a@x.org", name: "Alice New" }, { address: "b@x.org", name: "Work" }],
    });
  });

  it("leaves a custom fileAs alone", () => {
    const original: Contact = { id: "1", displayName: "Alice Old", givenName: "Alice", surname: "Old", fileAs: "The boss", emailAddresses: [] };
    const payload = buildContactPayload(draft({ ...original, emailAddresses: [{ address: "" }], surname: "New", displayName: "Alice New" } as Partial<ContactDraft>), original);
    expect(payload).toEqual({ surname: "New", displayName: "Alice New" });
  });
});

describe("birthdays", () => {
  it("uses the UTC calendar date", () => {
    expect(birthdayDate("1990-05-04T00:00:00Z")).toBe("1990-05-04");
    expect(formatBirthday("1990-05-04T00:00:00Z", "en-US")).toBe("May 4, 1990");
    expect(formatBirthday(undefined)).toBe("");
  });

  it("reads local midnight and outlook.com timestamps as the intended day", () => {
    expect(birthdayDate("1980-05-09T22:00:00Z")).toBe("1980-05-10");
    expect(birthdayDate("1980-05-09T23:00:00Z")).toBe("1980-05-10");
    expect(birthdayDate("1980-05-10T08:00:00Z")).toBe("1980-05-10");
    expect(birthdayDate("1980-05-10T11:59:00Z")).toBe("1980-05-10");
    expect(birthdayDate("nonsense")).toBeNull();
  });

  it("writes a time that is the same day everywhere", () => {
    expect(birthdayValue("1980-05-10")).toBe("1980-05-10T11:59:00Z");
    expect(birthdayValue(null)).toBeNull();
  });

  it("hides the placeholder year", () => {
    expect(formatBirthday("1604-05-10T11:59:00Z", "en-US")).toBe("May 10");
  });
});

describe("matchesContact", () => {
  const contact: Contact = {
    displayName: "Jörg Müller-Strauß", givenName: "Jörg", surname: "Müller-Strauß", nickName: "Joe", companyName: "Example GmbH",
    emailAddresses: [{ address: "john.m@gmail.com" }], mobilePhone: "+49 171 2345-678", businessPhones: ["030 1234"],
  };

  it("finds parts of names, companies, addresses and nicknames", () => {
    ["müller", "muller", "STRAUSS", "example", "gmail", "john.m@", "joe", "jörg gmbh"].forEach(q => expect(matchesContact(contact, q), q).toBe(true));
  });

  it("finds phone numbers however they are typed", () => {
    ["2345678", "0171 2345", "+49171", "030-1234"].forEach(q => expect(matchesContact(contact, q), q).toBe(true));
  });

  it("needs every word to match", () => {
    expect(matchesContact(contact, "jörg schmidt")).toBe(false);
    expect(matchesContact(contact, "999")).toBe(false);
    expect(matchesContact(contact, " ")).toBe(true);
  });
});

describe("splitDuplicates", () => {
  it("skips contacts that exist already or repeat in the file", () => {
    const existing: Contact[] = [{ displayName: "Alice Example", emailAddresses: [{ address: "Alice@x.org" }] }, { displayName: "Bob" }];
    const { fresh, duplicates } = splitDuplicates([
      { displayName: "alice example", emailAddresses: [{ address: "alice@x.org" }] },
      { displayName: "Alice Example", emailAddresses: [{ address: "other@x.org" }] },
      { displayName: "Bob" },
      { displayName: "Carol" },
      { displayName: "Carol" },
    ], existing);
    expect(fresh.map(c => c.emailAddresses?.[0]?.address || c.displayName)).toEqual(["other@x.org", "Carol"]);
    expect(duplicates).toHaveLength(3);
  });
});

describe("folders", () => {
  const folders = [
    { id: "b", displayName: "B" },
    { id: "a2", displayName: "Child", parentFolderId: "a" },
    { id: "a", displayName: "A", parentFolderId: "root" },
    { id: "a3", displayName: "Grandchild", parentFolderId: "a2" },
  ];
  it("orders the tree depth first with depth", () => {
    expect(orderFolders(folders).map(({ folder, depth }) => `${folder.id}:${depth}`)).toEqual(["a:0", "a2:1", "a3:2", "b:0"]);
  });
  it("finds nested descendants", () => {
    expect([...folderWithDescendants(folders, "a")].sort()).toEqual(["a", "a2", "a3"]);
  });
});

describe("runLimited", () => {
  it("keeps order and limits concurrency", async () => {
    let running = 0, peak = 0;
    const result = await runLimited([1, 2, 3, 4, 5, 6], 2, async n => {
      running++; peak = Math.max(peak, running);
      await new Promise(r => setTimeout(r, 1));
      running--;
      return n * 2;
    });
    expect(result).toEqual([2, 4, 6, 8, 10, 12]);
    expect(peak).toBe(2);
  });
});

describe("other address, chat addresses and children", () => {
  it("are part of a new contact", () => {
    const payload = buildContactPayload(draft({ givenName: "A", imAddresses: [" a@chat ", ""], children: ["Kim"], otherAddress: { city: "Graz" } }));
    expect(payload).toMatchObject({ imAddresses: ["a@chat"], children: ["Kim"], otherAddress: { street: "", city: "Graz", state: "", postalCode: "", countryOrRegion: "" } });
  });
  it("are cleared on update", () => {
    const original: Contact = { id: "1", displayName: "A", imAddresses: ["a@chat"], children: ["Kim"], otherAddress: { city: "Graz" } };
    const payload = buildContactPayload(draft({ ...original, imAddresses: [""], children: [], otherAddress: { city: "" } } as Partial<ContactDraft>), original);
    expect(payload).toEqual({ imAddresses: [], children: [], otherAddress: null });
  });
});

describe("list order", () => {
  const anna: Contact = { id: "1", displayName: "Anna Zeller", givenName: "Anna", surname: "Zeller", companyName: "Zeta", createdDateTime: "2024-01-01T00:00:00Z" };
  const bert: Contact = { id: "2", displayName: "Bert Adam", givenName: "Bert", surname: "Adam", createdDateTime: "2024-03-01T00:00:00Z" };
  const acme: Contact = { id: "3", displayName: "ACME", companyName: "ACME", createdDateTime: "2024-02-01T00:00:00Z" };
  const ids = (sort: Parameters<typeof sortContacts>[1]) => sortContacts([anna, bert, acme], sort).map(c => c.id);

  it("sorts by first name, last name, company and creation date", () => {
    expect(ids("firstName")).toEqual(["3", "1", "2"]);
    expect(ids("lastName")).toEqual(["3", "2", "1"]);
    expect(ids("company")).toEqual(["3", "1", "2"]);
    expect(ids("recent")).toEqual(["2", "3", "1"]);
  });
  it("derives the heading from the sort key", () => {
    expect(sectionOf(anna, "firstName")).toBe("A");
    expect(sectionOf(anna, "lastName")).toBe("Z");
    expect(sectionOf(anna, "company")).toBe("Z");
    expect(sectionOf(bert, "company")).toBe("–");
    expect(sectionOf(anna, "recent")).toBe("");
    expect(sectionOf({ displayName: "Özil" }, "firstName")).toBe("O");
    expect(sectionOf({ displayName: "1st Floor" }, "firstName")).toBe("#");
  });
  it("shows the name in the chosen order", () => {
    expect(listName(anna, "firstLast")).toBe("Anna Zeller");
    expect(listName(anna, "lastFirst")).toBe("Zeller, Anna");
    expect(listName(acme, "lastFirst")).toBe("ACME");
    expect(listName({ emailAddresses: [{ address: "a@x.org" }] }, "lastFirst")).toBe("a@x.org");
  });
});

describe("selection and views", () => {
  it("selects the range between anchor and target", () => {
    const ids = ["a", "b", "c", "d"];
    expect(rangeBetween(ids, "b", "d")).toEqual(["b", "c", "d"]);
    expect(rangeBetween(ids, "d", "b")).toEqual(["b", "c", "d"]);
    expect(rangeBetween(ids, undefined, "c")).toEqual(["c"]);
    expect(rangeBetween(ids, "gone", "c")).toEqual(["c"]);
    expect(rangeBetween(ids, "a", "gone")).toEqual([]);
  });
  it("reads the view from the route", () => {
    expect(parseView(undefined)).toEqual({ kind: "all" });
    expect(parseView("all")).toEqual({ kind: "all" });
    expect(parseView("contacts")).toEqual({ kind: "default" });
    expect(parseView("favorites")).toEqual({ kind: "favorites" });
    expect(parseView(categoryView("Red category"))).toEqual({ kind: "category", category: "Red category" });
    expect(parseView("AAMk=")).toEqual({ kind: "folder", folderId: "AAMk=" });
  });
  it("recognises favourites whatever the case of the property id", () => {
    expect(isFavorite({ singleValueExtendedProperties: [{ id: FAVORITE_PROPERTY.toUpperCase(), value: "true" }] })).toBe(true);
    expect(isFavorite({ singleValueExtendedProperties: [{ id: FAVORITE_PROPERTY, value: "false" }] })).toBe(false);
    expect(isFavorite({})).toBe(false);
  });
  it("collects one address per contact without repeats", () => {
    expect(recipientsOf([
      { displayName: "A", emailAddresses: [{ address: "a@x.org" }, { address: "a2@x.org" }] },
      { displayName: "A again", emailAddresses: [{ address: "A@x.org" }] },
      { displayName: "No mail" },
    ])).toEqual([{ address: "a@x.org", name: "A" }]);
  });
});

describe("duplicates", () => {
  it("groups contacts by name or address and puts the most complete one first", () => {
    const groups = findDuplicates([
      { id: "a", displayName: "René Müller" },
      { id: "b", displayName: "rene muller", emailAddresses: [{ address: "rene@example.com" }], companyName: "Example" },
      { id: "c", displayName: "R. Müller", emailAddresses: [{ address: "Rene@Example.com" }] },
      { id: "d", displayName: "Somebody else", emailAddresses: [{ address: "else@example.com" }] },
      { id: "e", emailAddresses: [] },
      { id: "f" },
    ]);
    expect(groups.map(g => g.contacts.map(c => c.id))).toEqual([["b", "c", "a"]]);
    expect(groups[0].certain).toBe(false);
  });

  it("is certain only when every contact shares an address", () => {
    const [group] = findDuplicates([
      { id: "a", displayName: "Ann", emailAddresses: [{ address: "ann@example.com" }] },
      { id: "b", displayName: "Ann Example", emailAddresses: [{ address: "ANN@example.com" }] },
    ]);
    expect(group.certain).toBe(true);
  });

  it("fills gaps of the kept contact and joins the lists", () => {
    const keep: Contact = { id: "a", displayName: "Ann", emailAddresses: [{ address: "ann@example.com" }], businessPhones: ["+49 30 1234"], categories: ["Work"], personalNotes: "first" };
    const other: Contact = {
      id: "b", displayName: "Ann Example", companyName: "Example", mobilePhone: "0170 1", emailAddresses: [{ address: "ANN@example.com" }, { address: "a@example.org" }],
      businessPhones: ["+49301234"], homeAddress: { city: "Berlin" }, categories: ["work", "Friends"], personalNotes: "second",
      singleValueExtendedProperties: [{ id: FAVORITE_PROPERTY, value: "true" }],
    };
    expect(mergeContacts(keep, [other])).toEqual({
      companyName: "Example",
      mobilePhone: "0170 1",
      homeAddress: { street: "", city: "Berlin", state: "", postalCode: "", countryOrRegion: "" },
      emailAddresses: [{ address: "ann@example.com" }, { address: "a@example.org" }],
      categories: ["Work", "Friends"],
      personalNotes: "first\n\nsecond",
      singleValueExtendedProperties: [{ id: FAVORITE_PROPERTY, value: "true" }],
    });
  });

  it("changes nothing when the others know nothing new", () => {
    const keep: Contact = { id: "a", displayName: "Ann", emailAddresses: [{ address: "ann@example.com" }], personalNotes: "note" };
    expect(mergeContacts(keep, [{ id: "b", displayName: "Ann", emailAddresses: [{ address: "ann@example.com" }], personalNotes: "note " }])).toEqual({});
  });

  it("writes what does not fit to the notes", () => {
    const keep: Contact = { id: "a", mobilePhone: "1", emailAddresses: [{ address: "1@x.io" }, { address: "2@x.io" }, { address: "3@x.io" }], homePhones: ["10", "20"] };
    const patch = mergeContacts(keep, [{ id: "b", mobilePhone: "2", emailAddresses: [{ address: "4@x.io" }], homePhones: ["30"] }]);
    expect(patch).toEqual({ personalNotes: "4@x.io\n\n30\n\n2" });
  });

  it("keeps as many chat addresses as the backend stores", () => {
    const keep: Contact = { id: "a", imAddresses: ["a@chat"], businessPhones: ["1"] };
    const others: Contact[] = [{ id: "b", imAddresses: ["b@chat"], businessPhones: ["2"] }];
    window.sessionStorage.setItem("auth.backend", "grommunio");
    expect(mergeContacts(keep, others)).toEqual({ businessPhones: ["1", "2"], personalNotes: "b@chat" });
    window.sessionStorage.setItem("auth.backend", "microsoft");
    expect(mergeContacts(keep, others)).toEqual({ businessPhones: ["1", "2"], imAddresses: ["a@chat", "b@chat"] });
    window.sessionStorage.removeItem("auth.backend");
  });
});

describe("contactFromAddress", () => {
  it("splits the name of a sender into its parts", () => {
    expect(contactFromAddress("Ada Maria Lovelace", "ada@example.org")).toEqual({
      givenName: "Ada Maria", surname: "Lovelace", displayName: "Ada Maria Lovelace", emailAddresses: [{ address: "ada@example.org", name: "Ada Maria Lovelace" }],
    });
    expect(contactFromAddress("Lovelace, Ada", "ada@example.org")).toMatchObject({ givenName: "Ada", surname: "Lovelace", displayName: "Lovelace, Ada" });
    expect(contactFromAddress("Ada", "ada@example.org")).toMatchObject({ givenName: "Ada", displayName: "Ada" });
  });

  it("leaves the name empty when only the address is known", () => {
    const bare = { emailAddresses: [{ address: "ada@example.org", name: "ada@example.org" }] };
    expect(contactFromAddress("ada@example.org", "ada@example.org")).toEqual(bare);
    expect(contactFromAddress(null, "ada@example.org")).toEqual(bare);
  });
});

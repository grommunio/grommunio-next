import { describe, expect, it } from "vitest";
import { contactsToCsv, contactsToVCard, csvToContacts, dayFirstLocale, decodeCsv, parseCsv, parseCsvDate, vcardToContacts } from "../vcard";

describe("parseCsv", () => {
  it("handles quotes, embedded separators and line breaks", () => {
    const rows = parseCsv('a,b,c\r\n"x, y","multi\nline","q""uote"\n');
    expect(rows).toEqual([["a", "b", "c"], ["x, y", "multi\nline", 'q"uote']]);
  });
  it("accepts semicolon separated files", () => {
    expect(parseCsv("a;b\n1;2")).toEqual([["a", "b"], ["1", "2"]]);
  });
  it("uses only the header's delimiter", () => {
    expect(parseCsv("a,b\nHead; EMEA,x")).toEqual([["a", "b"], ["Head; EMEA", "x"]]);
    expect(parseCsv("a;b\n1,5;x")).toEqual([["a", "b"], ["1,5", "x"]]);
  });
});

describe("csvToContacts", () => {
  it("maps Outlook columns", () => {
    const csv = "First Name,Last Name,E-mail Address,Mobile Phone,Company,Business City,Birthday\nAlice,Example,alice@example.com,+49 123,ACME,Vienna,1990-05-04\n";
    const [contact] = csvToContacts(csv);
    expect(contact.displayName).toBe("Alice Example");
    expect(contact.emailAddresses?.[0].address).toBe("alice@example.com");
    expect(contact.mobilePhone).toBe("+49 123");
    expect(contact.companyName).toBe("ACME");
    expect(contact.businessAddress?.city).toBe("Vienna");
    expect(contact.birthday).toBe("1990-05-04T11:59:00Z");
  });
  it("maps Google columns and strips the BOM", () => {
    const csv = "﻿Name,Given Name,Family Name,E-mail 1 - Value\nBob B,Bob,B,bob@example.com\n";
    const [contact] = csvToContacts(csv);
    expect(contact.displayName).toBe("Bob B");
    expect(contact.emailAddresses?.[0].address).toBe("bob@example.com");
  });
  it("ignores rows without a usable name", () => {
    expect(csvToContacts("First Name,Last Name\n,\n")).toHaveLength(0);
  });
});

describe("exports", () => {
  const contact = { displayName: "Alice Example", givenName: "Alice", surname: "Example", emailAddresses: [{ address: "alice@example.com" }], businessPhones: ["+1 555"], personalNotes: "a;b,c" };

  it("writes a vCard with escaped values", () => {
    const vcf = contactsToVCard([contact]);
    expect(vcf).toContain("BEGIN:VCARD");
    expect(vcf).toContain("FN:Alice Example");
    expect(vcf).toContain("N:Example;Alice;;;");
    expect(vcf).toContain("EMAIL;TYPE=INTERNET,PREF:alice@example.com");
    expect(vcf).toContain("TEL;TYPE=WORK,VOICE:+1 555");
    expect(vcf).toContain("NOTE:a\\;b\\,c");
    expect(vcf.trim().endsWith("END:VCARD")).toBe(true);
  });

  it("normalises CR line breaks in vCard values", () => {
    const vcf = contactsToVCard([{ displayName: "A", personalNotes: "one\r\ntwo\rthree" }]);
    expect(vcf).toContain("NOTE:one\\ntwo\\nthree\r\n");
    expect(vcf.replace(/\r\n/g, "")).not.toContain("\r");
  });

  it("quotes values containing semicolons in CSV", () => {
    const csv = contactsToCsv([{ displayName: "A", givenName: "A", jobTitle: "Head of Sales; EMEA", emailAddresses: [{ address: "a@x.org" }] }]);
    expect(csv).toContain('"Head of Sales; EMEA"');
    const [back] = csvToContacts(csv);
    expect(back.jobTitle).toBe("Head of Sales; EMEA");
    expect(back.emailAddresses?.[0].address).toBe("a@x.org");
  });

  it("writes CSV that parses back", () => {
    const csv = contactsToCsv([contact]);
    const [back] = csvToContacts(csv);
    expect(back.displayName).toBe("Alice Example");
    expect(back.emailAddresses?.[0].address).toBe("alice@example.com");
    expect(back.personalNotes).toBe("a;b,c");
  });
});

describe("parseCsvDate", () => {
  it("reads ISO, Outlook M/D/YYYY and D.M.YYYY birthdays", () => {
    expect(parseCsvDate("1990-05-04")).toBe("1990-05-04");
    expect(parseCsvDate("3/14/1980")).toBe("1980-03-14");
    expect(parseCsvDate("14.03.1980")).toBe("1980-03-14");
    expect(parseCsvDate("1.2.1975")).toBe("1975-02-01");
  });
  it("ignores Outlook's empty placeholder and invalid dates", () => {
    expect(parseCsvDate("0/0/00")).toBeUndefined();
    expect(parseCsvDate("")).toBeUndefined();
    expect(parseCsvDate("14/14/1980")).toBeUndefined();
    expect(parseCsvDate("31.02.1980")).toBeUndefined();
    expect(parseCsvDate("someday")).toBeUndefined();
  });
  it("imports Outlook birthdays", () => {
    const csv = "First Name,Birthday\nAlice,3/14/1980\nBob,0/0/00\n";
    const [alice, bob] = csvToContacts(csv);
    expect(alice.birthday).toBe("1980-03-14T11:59:00Z");
    expect(bob.birthday).toBeUndefined();
  });
  it("reads slashed dates day first when the numbers or the locale say so", () => {
    expect(parseCsvDate("14/3/1980")).toBe("1980-03-14");
    expect(parseCsvDate("3/4/1980")).toBe("1980-03-04");
    expect(parseCsvDate("3/4/1980", true)).toBe("1980-04-03");
    expect(parseCsvDate("3/14/1980", true)).toBe("1980-03-14");
    expect(dayFirstLocale("en-US")).toBe(false);
    expect(dayFirstLocale("en-GB")).toBe(true);
    expect(dayFirstLocale("de-DE")).toBe(true);
  });
});

describe("localised and ANSI files", () => {
  it("maps German Outlook columns", () => {
    const csv = '"Vorname";"Nachname";"Firma";"Straße geschäftlich";"Ort geschäftlich";"Mobiltelefon";"E-Mail-Adresse";"Geburtstag"\n"Jörg";"Müller";"Beispiel GmbH";"Hauptstraße 1";"Wien";"+43 1";"j@x.org";"4.5.1990"\n';
    expect(csvToContacts(csv)).toEqual([{
      displayName: "Jörg Müller", givenName: "Jörg", surname: "Müller", middleName: undefined, nickName: undefined, companyName: "Beispiel GmbH",
      businessAddress: { street: "Hauptstraße 1", city: "Wien", state: "", postalCode: "", countryOrRegion: "" },
      mobilePhone: "+43 1", emailAddresses: [{ address: "j@x.org", name: "Jörg Müller" }], birthday: "1990-05-04T11:59:00Z",
    }]);
  });
  it("falls back to Windows-1252 when the file is not UTF-8", () => {
    expect(decodeCsv(new Uint8Array([0x4d, 0xfc, 0x6c, 0x6c, 0x65, 0x72]).buffer)).toBe("Müller");
    expect(decodeCsv(new TextEncoder().encode("Müller").buffer)).toBe("Müller");
    expect(decodeCsv(new Uint8Array([0xff, 0xfe, 0x4d, 0x00, 0xfc, 0x00]).buffer)).toBe("Mü");
  });
  it("exports the day a birthday is shown as", () => {
    expect(contactsToVCard([{ displayName: "A", birthday: "1980-05-09T22:00:00Z" }])).toContain("BDAY:1980-05-10");
    expect(contactsToVCard([{ displayName: "A", birthday: "1604-05-10T11:59:00Z" }])).toContain("BDAY;X-APPLE-OMIT-YEAR=1604:1604-05-10");
    expect(contactsToCsv([{ displayName: "A", birthday: "1980-05-09T22:00:00Z" }])).toContain("1980-05-10");
  });
});

describe("CSV round trip", () => {
  it("keeps contacts that only have a display name or a company", () => {
    const back = csvToContacts(contactsToCsv([{ displayName: "Front Desk" }, { displayName: "ACME", companyName: "ACME" }]));
    expect(back.map(c => c.displayName)).toEqual(["Front Desk", "ACME"]);
  });
  it("keeps categories, the other address and second phone numbers", () => {
    const [back] = csvToContacts(contactsToCsv([{
      displayName: "Alice", categories: ["Red", "Blue"], otherAddress: { city: "Graz" }, businessPhones: ["+43 1", "+43 2"], homePhones: ["+43 3", "+43 4"],
    }]));
    expect(back).toMatchObject({ categories: ["Red", "Blue"], otherAddress: { city: "Graz" }, businessPhones: ["+43 1", "+43 2"], homePhones: ["+43 3", "+43 4"] });
  });
  it("starts with a BOM so Excel reads UTF-8", () => {
    expect(contactsToCsv([{ displayName: "Jörg" }]).charCodeAt(0)).toBe(0xfeff);
  });
  it("defuses formulas but leaves phone numbers alone", () => {
    const csv = contactsToCsv([{ displayName: "=HYPERLINK(\"http://x\")", companyName: "@SUM(A1)", jobTitle: "-1+1", nickName: "+cmd|x", mobilePhone: "+49 (30) 123-45" }]);
    expect(csv).toContain("\"'=HYPERLINK(\"\"http://x\"\")\"");
    expect(csv).toContain(",'@SUM(A1),");
    expect(csv).toContain(",'-1+1,");
    expect(csv).toContain(",'+cmd|x,");
    expect(csv).toContain(",+49 (30) 123-45,");
    const [back] = csvToContacts(csv);
    expect(back).toMatchObject({ displayName: "=HYPERLINK(\"http://x\")", companyName: "@SUM(A1)", jobTitle: "-1+1", nickName: "+cmd|x", mobilePhone: "+49 (30) 123-45" });
  });
});

describe("vCard import", () => {
  const full = {
    id: "id1", displayName: "Dr. Alice Example", givenName: "Alice", surname: "Example", middleName: "B.", title: "Dr.", nickName: "Al",
    companyName: "ACME, Inc.", department: "R;D", jobTitle: "Head", emailAddresses: [{ address: "alice@example.com" }, { address: "a@example.org" }],
    businessPhones: ["+1 555"], homePhones: ["+1 666"], mobilePhone: "+1 777", imAddresses: ["alice@chat.example.com"],
    businessAddress: { street: "1 Main St", city: "Vienna", state: "W", postalCode: "1010", countryOrRegion: "Austria" },
    otherAddress: { city: "Graz" }, birthday: "1980-05-10T11:59:00Z", businessHomePage: "https://example.com/a?b=1,2",
    personalNotes: "line one\nline two; with, punctuation and a long tail that has to be folded over several lines of the file",
    categories: ["Red", "Blue, light"], lastModifiedDateTime: "2024-01-01T00:00:00Z",
  };

  it("reads back what was exported", () => {
    const vcf = contactsToVCard([full], { id1: { type: "image/png", base64: "aGVsbG8=".repeat(20) } });
    expect(vcf.split("\r\n").every(line => line.length <= 75)).toBe(true);
    expect(vcf).toContain("UID:id1");
    expect(vcf).toContain("REV:2024-01-01T00:00:00Z");
    const [{ contact, photo }] = vcardToContacts(vcf);
    expect(contact).toEqual({
      displayName: full.displayName, givenName: "Alice", surname: "Example", middleName: "B.", title: "Dr.", nickName: "Al",
      companyName: "ACME, Inc.", department: "R;D", jobTitle: "Head",
      emailAddresses: [{ address: "alice@example.com", name: full.displayName }, { address: "a@example.org", name: full.displayName }],
      businessPhones: ["+1 555"], homePhones: ["+1 666"], mobilePhone: "+1 777", imAddresses: ["alice@chat.example.com"],
      businessAddress: full.businessAddress, otherAddress: { street: "", city: "Graz", state: "", postalCode: "", countryOrRegion: "" },
      birthday: "1980-05-10T11:59:00Z", businessHomePage: full.businessHomePage, personalNotes: full.personalNotes, categories: ["Red", "Blue, light"],
    });
    expect(photo).toEqual({ type: "image/png", base64: "aGVsbG8=".repeat(20) });
  });

  it("reads vCard 2.1 with quoted-printable values", () => {
    const vcf = [
      "BEGIN:VCARD", "VERSION:2.1", "N;CHARSET=ISO-8859-1;ENCODING=QUOTED-PRINTABLE:M=FCller;J=F6rg", "TEL;WORK;VOICE:+43 1", "TEL;CELL:+43 660",
      "NOTE;ENCODING=QUOTED-PRINTABLE:erste Zeile=0D=0A=", "zweite Zeile", "EMAIL;PREF;INTERNET:j@x.org", "END:VCARD",
    ].join("\r\n");
    expect(vcardToContacts(vcf)).toEqual([{
      contact: {
        displayName: "Jörg Müller", givenName: "Jörg", surname: "Müller", businessPhones: ["+43 1"], mobilePhone: "+43 660",
        personalNotes: "erste Zeile\r\nzweite Zeile", emailAddresses: [{ address: "j@x.org", name: "Jörg Müller" }],
      },
      photo: undefined,
    }]);
  });

  it("reads vCard 4.0 properties, grouped lines and several cards", () => {
    const vcf = [
      "BEGIN:VCARD", "VERSION:4.0", "FN:Bob", "item1.EMAIL;TYPE=work:bob@x.org", "BDAY:--0412", "ADR;TYPE=home:;;Street 1;Linz;;4020;Austria",
      "PHOTO:data:image/jpeg;base64,AAAA", "IMPP:xmpp:bob@x.org", "END:VCARD",
      "BEGIN:VCARD", "VERSION:3.0", "ORG:Only Company", "PHOTO;ENCODING=b;TYPE=GIF:AAAA", "END:VCARD",
      "BEGIN:VCARD", "VERSION:3.0", "TEL:123", "END:VCARD",
    ].join("\n");
    const entries = vcardToContacts(vcf);
    expect(entries).toHaveLength(2);
    expect(entries[0].contact).toMatchObject({
      displayName: "Bob", emailAddresses: [{ address: "bob@x.org", name: "Bob" }], birthday: "1604-04-12T11:59:00Z",
      homeAddress: { street: "Street 1", city: "Linz", postalCode: "4020", countryOrRegion: "Austria" }, imAddresses: ["xmpp:bob@x.org"],
    });
    expect(entries[0].photo).toEqual({ type: "image/jpeg", base64: "AAAA" });
    expect(entries[1]).toEqual({ contact: { displayName: "Only Company", companyName: "Only Company" }, photo: undefined });
  });

  it("writes numbers and chat addresses beyond the stored slots to the notes", () => {
    const vcf = [
      "BEGIN:VCARD", "FN:Bob", "TEL;TYPE=WORK:1", "TEL;TYPE=WORK:2", "TEL;TYPE=WORK:3", "IMPP:xmpp:a@x.org", "IMPP:xmpp:b@x.org",
      "IMPP:xmpp:c@x.org", "IMPP:xmpp:d@x.org", "NOTE:hello", "END:VCARD",
    ].join("\n");
    window.sessionStorage.setItem("auth.backend", "microsoft");
    expect(vcardToContacts(vcf)[0].contact).toMatchObject({
      businessPhones: ["1", "2"], imAddresses: ["xmpp:a@x.org", "xmpp:b@x.org", "xmpp:c@x.org"], personalNotes: "hello\n3\nxmpp:d@x.org",
    });
    window.sessionStorage.setItem("auth.backend", "grommunio");
    expect(vcardToContacts(vcf)[0].contact).toMatchObject({
      businessPhones: ["1", "2"], imAddresses: ["xmpp:a@x.org"], personalNotes: "hello\n3\nxmpp:b@x.org\nxmpp:c@x.org\nxmpp:d@x.org",
    });
    window.sessionStorage.removeItem("auth.backend");
  });
});

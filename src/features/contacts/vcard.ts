// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import type { Contact, PhysicalAddress } from "microsoft-graph";
import { birthdayDate, birthdayHasYear, birthdayValue, MAX_PHONES, maxIm } from "./contactUtils";

const esc = (v?: string | null) => (v || "").replace(/\r\n?/g, "\n").replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/[,;]/g, m => "\\" + m);

function adr(address?: PhysicalAddress | null): string {
  if (!address) return "";
  return [";;", esc(address.street), ";", esc(address.city), ";", esc(address.state), ";", esc(address.postalCode), ";", esc(address.countryOrRegion)].join("");
}

export type VCardPhoto = { type: string; base64: string };

// Lines are limited to 75 characters, continuation lines start with a space
function fold(line: string): string {
  const parts: string[] = [];
  let rest = line;
  let size = 75;
  while (rest.length > size) {
    // never between the halves of a surrogate pair
    const cut = (rest.charCodeAt(size - 1) & 0xfc00) === 0xd800 ? size - 1 : size;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
    size = 74;
  }
  parts.push(rest);
  return parts.join("\r\n ");
}

const hasAddress = (a?: PhysicalAddress | null): a is PhysicalAddress => Boolean(a && Object.values(a).some(Boolean));

// photos by contact id
export function contactsToVCard(contacts: Contact[], photos: Record<string, VCardPhoto> = {}): string {
  return contacts.map(c => {
    const lines = ["BEGIN:VCARD", "VERSION:3.0"];
    if (c.id) lines.push(`UID:${esc(c.id)}`);
    lines.push(`FN:${esc(c.displayName)}`);
    lines.push(`N:${esc(c.surname)};${esc(c.givenName)};${esc(c.middleName)};${esc(c.title)};`);
    if (c.nickName) lines.push(`NICKNAME:${esc(c.nickName)}`);
    if (c.companyName || c.department) lines.push(`ORG:${esc(c.companyName)};${esc(c.department)}`);
    if (c.jobTitle) lines.push(`TITLE:${esc(c.jobTitle)}`);
    (c.emailAddresses || []).forEach((e, i) => e.address && lines.push(`EMAIL;TYPE=INTERNET${i === 0 ? ",PREF" : ""}:${esc(e.address)}`));
    (c.businessPhones || []).forEach(p => lines.push(`TEL;TYPE=WORK,VOICE:${esc(p)}`));
    (c.homePhones || []).forEach(p => lines.push(`TEL;TYPE=HOME,VOICE:${esc(p)}`));
    if (c.mobilePhone) lines.push(`TEL;TYPE=CELL:${esc(c.mobilePhone)}`);
    (c.imAddresses || []).forEach(im => im && lines.push(`IMPP:${/^[a-z][a-z0-9+.-]*:/i.test(im) ? esc(im) : "im:" + esc(im)}`));
    if (hasAddress(c.businessAddress)) lines.push(`ADR;TYPE=WORK:${adr(c.businessAddress)}`);
    if (hasAddress(c.homeAddress)) lines.push(`ADR;TYPE=HOME:${adr(c.homeAddress)}`);
    if (hasAddress(c.otherAddress)) lines.push(`ADR;TYPE=OTHER:${adr(c.otherAddress)}`);
    // Year 1604 marks a birthday without a year, the same way Apple exports it
    if (birthdayDate(c.birthday)) lines.push(`BDAY${birthdayHasYear(c.birthday) ? "" : ";X-APPLE-OMIT-YEAR=1604"}:${birthdayDate(c.birthday)}`);
    if (c.businessHomePage) lines.push(`URL:${esc(c.businessHomePage)}`);
    if (c.personalNotes) lines.push(`NOTE:${esc(c.personalNotes)}`);
    (c.categories || []).length && lines.push(`CATEGORIES:${(c.categories || []).map(esc).join(",")}`);
    const photo = c.id ? photos[c.id] : undefined;
    if (photo) lines.push(`PHOTO;ENCODING=b;TYPE=${photo.type.replace(/^image\//, "").toUpperCase()}:${photo.base64}`);
    if (c.lastModifiedDateTime) lines.push(`REV:${c.lastModifiedDateTime}`);
    lines.push("END:VCARD");
    return lines.map(fold).join("\r\n");
  }).join("\r\n") + "\r\n";
}

export type VCardEntry = { contact: Contact; photo?: VCardPhoto };

type VCardLine = { name: string; types: Set<string>; params: Record<string, string>; value: string };

const unescapeText = (v: string) => v.replace(/\\([\s\S])/g, (_m, ch: string) => ch === "n" || ch === "N" ? "\n" : ch);

// Splits at separators that are not escaped with a backslash
function splitValue(value: string, separator: string): string[] {
  const out: string[] = [];
  let current = "";
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "\\" && i + 1 < value.length) current += value[i] + value[++i];
    else if (value[i] === separator) { out.push(current); current = ""; }
    else current += value[i];
  }
  out.push(current);
  return out.map(part => unescapeText(part).trim());
}

function decodeQuotedPrintable(value: string, charset?: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < value.length; i++) {
    const hex = value[i] === "=" ? value.slice(i + 1, i + 3) : "";
    if (/^[0-9a-f]{2}$/i.test(hex)) { bytes.push(parseInt(hex, 16)); i += 2; }
    else new TextEncoder().encode(value[i]).forEach(b => bytes.push(b));
  }
  try {
    return new TextDecoder(charset || "utf-8").decode(new Uint8Array(bytes));
  } catch {
    return new TextDecoder().decode(new Uint8Array(bytes));
  }
}

function parseVCardLine(line: string): VCardLine | null {
  let colon = -1, quoted = false;
  for (let i = 0; i < line.length && colon === -1; i++) {
    if (line[i] === '"') quoted = !quoted;
    else if (line[i] === ":" && !quoted) colon = i;
  }
  if (colon === -1) return null;
  const [rawName, ...rawParams] = line.slice(0, colon).split(";");
  const types = new Set<string>();
  const params: Record<string, string> = {};
  rawParams.forEach(param => {
    const eq = param.indexOf("=");
    const key = eq === -1 ? "" : param.slice(0, eq).toUpperCase();
    const text = (eq === -1 ? param : param.slice(eq + 1)).replace(/"/g, "");
    // vCard 2.1 writes bare values: TEL;WORK;VOICE and NOTE;QUOTED-PRINTABLE
    if (!key && /^(QUOTED-PRINTABLE|BASE64|B)$/i.test(text)) params.ENCODING = text.toUpperCase();
    else if (!key || key === "TYPE") text.split(",").forEach(type => types.add(type.trim().toUpperCase()));
    else params[key] = text;
  });
  let value = line.slice(colon + 1);
  if ((params.ENCODING || "").toUpperCase() === "QUOTED-PRINTABLE") value = decodeQuotedPrintable(value, params.CHARSET);
  // A group prefix as in item1.EMAIL carries no meaning here
  return { name: rawName.slice(rawName.lastIndexOf(".") + 1).toUpperCase(), types, params, value };
}

function unfoldVCard(text: string): string[] {
  const lines: string[] = [];
  let softBreak = false;
  text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/).forEach(line => {
    if (softBreak) lines[lines.length - 1] = lines[lines.length - 1].slice(0, -1) + line;
    else if (/^[ \t]/.test(line) && lines.length) lines[lines.length - 1] += line.slice(1);
    else lines.push(line);
    const last = lines[lines.length - 1];
    softBreak = last.endsWith("=") && /ENCODING=QUOTED-PRINTABLE|;QUOTED-PRINTABLE/i.test(last.slice(0, last.indexOf(":") + 1));
  });
  return lines;
}

function vcardBirthday(line: VCardLine): string | null {
  const match = /^(\d{4}|--)-?(\d{2})-?(\d{2})/.exec(line.value.trim());
  if (!match) return null;
  const year = match[1] === "--" || line.params["X-APPLE-OMIT-YEAR"] ? "1604" : match[1];
  return birthdayValue(`${year}-${match[2]}-${match[3]}`);
}

function vcardPhoto(line: VCardLine): VCardPhoto | undefined {
  const data = /^data:(image\/[a-z0-9.+-]+);base64,(.*)$/i.exec(line.value.trim());
  const encoded = /^(B|BASE64)$/i.test(line.params.ENCODING || "");
  if (!data && !encoded) return undefined;
  const format = [...line.types].find(type => /^(JPE?G|PNG)$/.test(type));
  const type = data ? data[1].toLowerCase() : format === "PNG" ? "image/png" : format ? "image/jpeg" : "";
  const base64 = (data ? data[2] : line.value).replace(/\s/g, "");
  // The only formats Graph takes
  return /^image\/(jpeg|png)$/.test(type) && base64 ? { type, base64 } : undefined;
}

// Reads vCard 2.1, 3.0 and 4.0
export function vcardToContacts(text: string): VCardEntry[] {
  const entries: VCardEntry[] = [];
  let contact: Contact | null = null;
  let photo: VCardPhoto | undefined;
  // Phone numbers and chat addresses the contact has no room for; they go to the notes
  let extra: string[] = [];
  unfoldVCard(text).forEach(raw => {
    const line = parseVCardLine(raw);
    if (!line) return;
    if (line.name === "BEGIN" && line.value.trim().toUpperCase() === "VCARD") { contact = {}; photo = undefined; extra = []; return; }
    const c = contact;
    if (!c) return;
    const value = unescapeText(line.value).trim();
    const push = (key: "businessPhones" | "homePhones" | "imAddresses", v: string) => {
      const have = c[key] || [];
      if (have.length < (key === "imAddresses" ? maxIm() : MAX_PHONES)) c[key] = [...have, v];
      else extra.push(v);
    };
    switch (line.name) {
    case "END": {
      const emails = c.emailAddresses || [];
      c.displayName = c.displayName || [c.givenName, c.middleName, c.surname].filter(Boolean).join(" ") || c.companyName || emails[0]?.address || "";
      emails.forEach(e => { e.name = c.displayName; });
      if (extra.length) c.personalNotes = [c.personalNotes, ...new Set(extra)].filter(Boolean).join("\n");
      if (c.displayName) entries.push({ contact: c, photo });
      contact = null;
      break;
    }
    case "FN": c.displayName = value; break;
    case "N": {
      const [surname, givenName, middleName, title] = splitValue(line.value, ";");
      if (surname) c.surname = surname;
      if (givenName) c.givenName = givenName;
      if (middleName) c.middleName = middleName;
      if (title) c.title = title;
      break;
    }
    case "NICKNAME": if (value) c.nickName = value; break;
    case "ORG": {
      const [company, department] = splitValue(line.value, ";");
      if (company) c.companyName = company;
      if (department) c.department = department;
      break;
    }
    case "TITLE": if (value) c.jobTitle = value; break;
    case "EMAIL":
      if (value && (c.emailAddresses || []).length < 3) c.emailAddresses = [...(c.emailAddresses || []), { address: value }];
      break;
    case "TEL":
      if (!value || line.types.has("FAX")) break;
      if (line.types.has("CELL") && !c.mobilePhone) c.mobilePhone = value;
      else if (line.types.has("WORK")) push("businessPhones", value);
      else if (line.types.has("HOME") || c.mobilePhone) push("homePhones", value);
      else c.mobilePhone = value;
      break;
    case "ADR": {
      const [, , street, city, state, postalCode, countryOrRegion] = splitValue(line.value, ";");
      const address = { street: street || "", city: city || "", state: state || "", postalCode: postalCode || "", countryOrRegion: countryOrRegion || "" };
      const key = line.types.has("WORK") ? "businessAddress" : line.types.has("HOME") ? "homeAddress" : "otherAddress";
      if (hasAddress(address) && !c[key]) c[key] = address;
      break;
    }
    case "BDAY": {
      const birthday = vcardBirthday(line);
      if (birthday) c.birthday = birthday;
      break;
    }
    case "URL": if (value && !c.businessHomePage) c.businessHomePage = value; break;
    case "NOTE": if (value) c.personalNotes = unescapeText(line.value); break;
    case "CATEGORIES": c.categories = splitValue(line.value, ",").filter(Boolean); break;
    case "IMPP": if (value) push("imAddresses", value.replace(/^im:/i, "")); break;
    case "PHOTO": photo = photo || vcardPhoto(line); break;
    }
  });
  return entries;
}

const CSV_COLUMNS: Array<[string, (c: Contact) => string]> = [
  ["First Name", c => c.givenName || ""],
  ["Middle Name", c => c.middleName || ""],
  ["Last Name", c => c.surname || ""],
  ["Title", c => c.title || ""],
  ["Nickname", c => c.nickName || ""],
  ["Display Name", c => c.displayName || ""],
  ["E-mail Address", c => c.emailAddresses?.[0]?.address || ""],
  ["E-mail 2 Address", c => c.emailAddresses?.[1]?.address || ""],
  ["E-mail 3 Address", c => c.emailAddresses?.[2]?.address || ""],
  ["Mobile Phone", c => c.mobilePhone || ""],
  ["Business Phone", c => c.businessPhones?.[0] || ""],
  ["Business Phone 2", c => c.businessPhones?.[1] || ""],
  ["Home Phone", c => c.homePhones?.[0] || ""],
  ["Home Phone 2", c => c.homePhones?.[1] || ""],
  ["Company", c => c.companyName || ""],
  ["Job Title", c => c.jobTitle || ""],
  ["Department", c => c.department || ""],
  ["Business Street", c => c.businessAddress?.street || ""],
  ["Business City", c => c.businessAddress?.city || ""],
  ["Business State", c => c.businessAddress?.state || ""],
  ["Business Postal Code", c => c.businessAddress?.postalCode || ""],
  ["Business Country/Region", c => c.businessAddress?.countryOrRegion || ""],
  ["Home Street", c => c.homeAddress?.street || ""],
  ["Home City", c => c.homeAddress?.city || ""],
  ["Home State", c => c.homeAddress?.state || ""],
  ["Home Postal Code", c => c.homeAddress?.postalCode || ""],
  ["Home Country/Region", c => c.homeAddress?.countryOrRegion || ""],
  ["Other Street", c => c.otherAddress?.street || ""],
  ["Other City", c => c.otherAddress?.city || ""],
  ["Other State", c => c.otherAddress?.state || ""],
  ["Other Postal Code", c => c.otherAddress?.postalCode || ""],
  ["Other Country/Region", c => c.otherAddress?.countryOrRegion || ""],
  ["Birthday", c => birthdayDate(c.birthday) || ""],
  ["Web Page", c => c.businessHomePage || ""],
  ["Categories", c => (c.categories || []).join(";")],
  ["Notes", c => c.personalNotes || ""],
];

// Spreadsheets run a cell that starts like a formula. Phone numbers such as +49 30 … stay as they are.
const guardFormula = (v: string) => /^[=@\t\r]/.test(v) || (/^[+-]/.test(v) && !/^[+-][\d\s()./-]+$/.test(v)) ? "'" + v : v;

const csvCell = (value: string) => {
  const v = guardFormula(value);
  return /[",;\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
};

export function contactsToCsv(contacts: Contact[]): string {
  const header = CSV_COLUMNS.map(([name]) => csvCell(name)).join(",");
  const rows = contacts.map(c => CSV_COLUMNS.map(([, get]) => csvCell(get(c))).join(","));
  // Excel only reads the file as UTF-8 when it starts with a BOM
  return "\uFEFF" + [header, ...rows].join("\r\n") + "\r\n";
}

// ',' or ';', counted outside quotes in the header
function detectDelimiter(text: string): "," | ";" {
  let commas = 0, semis = 0, quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === "\n" || ch === "\r")) break;
    else if (!quoted && ch === ",") commas++;
    else if (!quoted && ch === ";") semis++;
  }
  return semis > commas ? ";" : ",";
}

export function parseCsv(text: string): string[][] {
  const delimiter = detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some(c => c !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some(c => c !== "")) rows.push(row);
  return rows;
}

// Outlook for Windows exports in the ANSI code page, everything else in UTF-8 or UTF-16
export function decodeCsv(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ß/g, "ss").toLowerCase().replace(/[^a-z0-9]/g, "");

// Whether a locale writes 3/4/1980 as the 3rd of April
export function dayFirstLocale(locale?: string): boolean {
  try {
    const parts = new Intl.DateTimeFormat(locale, { day: "numeric", month: "numeric", year: "numeric" }).formatToParts(new Date(Date.UTC(2000, 0, 2)));
    return parts.findIndex(p => p.type === "day") < parts.findIndex(p => p.type === "month");
  } catch {
    return false;
  }
}

// English Outlook and Google export layouts, plus the German Outlook one
const CSV_HEADERS = {
  first: ["First Name", "Given Name", "Vorname"],
  middle: ["Middle Name", "Additional Name", "Weitere Vornamen"],
  last: ["Last Name", "Family Name", "Nachname"],
  display: ["Display Name", "Name"],
  title: ["Title", "Name Prefix", "Anrede"],
  nick: ["Nickname", "Spitzname"],
  email1: ["E-mail Address", "E-mail 1 - Value", "Email", "E-Mail-Adresse"],
  email2: ["E-mail 2 Address", "E-mail 2 - Value", "E-Mail 2: Adresse"],
  email3: ["E-mail 3 Address", "E-mail 3 - Value", "E-Mail 3: Adresse"],
  mobile: ["Mobile Phone", "Phone 1 - Value", "Mobiltelefon"],
  business: ["Business Phone", "Phone 2 - Value", "Telefon geschäftlich"],
  business2: ["Business Phone 2", "Telefon geschäftlich 2"],
  home: ["Home Phone", "Telefon privat"],
  home2: ["Home Phone 2", "Telefon privat 2"],
  company: ["Company", "Organization 1 - Name", "Organization Name", "Firma"],
  job: ["Job Title", "Organization 1 - Title", "Organization Title", "Position"],
  department: ["Department", "Organization 1 - Department", "Organization Department", "Abteilung"],
  bStreet: ["Business Street", "Straße geschäftlich"],
  bCity: ["Business City", "Ort geschäftlich"],
  bState: ["Business State", "Region geschäftlich", "Bundesland/Kanton geschäftlich"],
  bZip: ["Business Postal Code", "Postleitzahl geschäftlich"],
  bCountry: ["Business Country/Region", "Land/Region geschäftlich"],
  hStreet: ["Home Street", "Straße privat"],
  hCity: ["Home City", "Ort privat"],
  hState: ["Home State", "Region privat", "Bundesland/Kanton privat"],
  hZip: ["Home Postal Code", "Postleitzahl privat"],
  hCountry: ["Home Country/Region", "Land/Region privat"],
  oStreet: ["Other Street", "Weitere Straße"],
  oCity: ["Other City", "Weiterer Ort"],
  oState: ["Other State", "Weitere Region", "Weiteres Bundesland/Kanton"],
  oZip: ["Other Postal Code", "Weitere Postleitzahl"],
  oCountry: ["Other Country/Region", "Weiteres Land/Region"],
  categories: ["Categories", "Kategorien"],
  birthday: ["Birthday", "Geburtstag"],
  web: ["Web Page", "Website 1 - Value", "Webseite"],
  notes: ["Notes", "Notizen"],
};

export function csvToContacts(text: string, dayFirst = dayFirstLocale()): Contact[] {
  const rows = parseCsv(text.replace(/^\uFEFF/, ""));
  if (rows.length < 2) return [];
  const header = rows[0].map(norm);
  const cols = {} as Record<keyof typeof CSV_HEADERS, number>;
  (Object.keys(CSV_HEADERS) as Array<keyof typeof CSV_HEADERS>).forEach(key => {
    cols[key] = CSV_HEADERS[key].map(name => header.indexOf(norm(name))).find(idx => idx !== -1) ?? -1;
  });
  // The quote that guards formula-like cells on export is dropped again
  const get = (row: string[], idx: number) => idx >= 0 ? (row[idx] || "").trim().replace(/^'(?=[=+\-@\t\r])/, "") : "";
  return rows.slice(1).map(row => {
    const givenName = get(row, cols.first);
    const surname = get(row, cols.last);
    const emails = [get(row, cols.email1), get(row, cols.email2), get(row, cols.email3)].filter(Boolean);
    const displayName = get(row, cols.display) || [givenName, get(row, cols.middle), surname].filter(Boolean).join(" ") || get(row, cols.company) || emails[0] || "";
    const contact: Contact = { displayName, givenName, surname, middleName: get(row, cols.middle) || undefined, nickName: get(row, cols.nick) || undefined };
    if (get(row, cols.title)) contact.title = get(row, cols.title);
    if (emails.length) contact.emailAddresses = emails.map(address => ({ address, name: displayName }));
    if (get(row, cols.mobile)) contact.mobilePhone = get(row, cols.mobile);
    const business = [get(row, cols.business), get(row, cols.business2)].filter(Boolean);
    if (business.length) contact.businessPhones = business;
    const home = [get(row, cols.home), get(row, cols.home2)].filter(Boolean);
    if (home.length) contact.homePhones = home;
    if (get(row, cols.company)) contact.companyName = get(row, cols.company);
    if (get(row, cols.job)) contact.jobTitle = get(row, cols.job);
    if (get(row, cols.department)) contact.department = get(row, cols.department);
    const bAddr = { street: get(row, cols.bStreet), city: get(row, cols.bCity), state: get(row, cols.bState), postalCode: get(row, cols.bZip), countryOrRegion: get(row, cols.bCountry) };
    if (Object.values(bAddr).some(Boolean)) contact.businessAddress = bAddr;
    const hAddr = { street: get(row, cols.hStreet), city: get(row, cols.hCity), state: get(row, cols.hState), postalCode: get(row, cols.hZip), countryOrRegion: get(row, cols.hCountry) };
    if (Object.values(hAddr).some(Boolean)) contact.homeAddress = hAddr;
    const oAddr = { street: get(row, cols.oStreet), city: get(row, cols.oCity), state: get(row, cols.oState), postalCode: get(row, cols.oZip), countryOrRegion: get(row, cols.oCountry) };
    if (Object.values(oAddr).some(Boolean)) contact.otherAddress = oAddr;
    const categories = get(row, cols.categories).split(";").map(c => c.trim()).filter(Boolean);
    if (categories.length) contact.categories = categories;
    const bday = parseCsvDate(get(row, cols.birthday), dayFirst);
    if (bday) contact.birthday = birthdayValue(bday);
    if (get(row, cols.web)) contact.businessHomePage = get(row, cols.web);
    if (get(row, cols.notes)) contact.personalNotes = get(row, cols.notes);
    return contact;
  }).filter(c => c.displayName);
}

// ISO, D.M.YYYY or slashed. A slashed date is M/D/YYYY (Outlook en-US) unless
// the numbers or the locale say the day comes first. Outlook writes "0/0/00" for none.
export function parseCsvDate(value: string, dayFirst = false): string | undefined {
  const text = value.trim();
  let y: number, m: number, d: number;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  if (match) [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else if ((match = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(text))) {
    const [a, b] = [Number(match[1]), Number(match[2])];
    [d, m, y] = a > 12 || (dayFirst && b <= 12) ? [a, b, Number(match[3])] : [b, a, Number(match[3])];
  } else if ((match = /^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})$/.exec(text))) [d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else return undefined;
  if (match[3].length === 2 && !match[0].includes("-")) {
    // Two-digit years: not in the future
    const century = Math.floor(new Date().getFullYear() / 100) * 100;
    y = century + y > new Date().getFullYear() ? century - 100 + y : century + y;
  }
  const date = new Date(Date.UTC(y, m - 1, d));
  if (m < 1 || d < 1 || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return undefined;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function downloadText(filename: string, content: string, type: string) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

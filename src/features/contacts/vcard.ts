// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import type { Contact, PhysicalAddress } from "microsoft-graph";
import { birthdayDate, birthdayHasYear, birthdayValue } from "./contactUtils";

const esc = (v?: string | null) => (v || "").replace(/\r\n?/g, "\n").replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/[,;]/g, m => "\\" + m);

function adr(address?: PhysicalAddress | null): string {
  if (!address) return "";
  return [";;", esc(address.street), ";", esc(address.city), ";", esc(address.state), ";", esc(address.postalCode), ";", esc(address.countryOrRegion)].join("");
}

export function contactsToVCard(contacts: Contact[]): string {
  return contacts.map(c => {
    const lines = ["BEGIN:VCARD", "VERSION:3.0"];
    lines.push(`FN:${esc(c.displayName)}`);
    lines.push(`N:${esc(c.surname)};${esc(c.givenName)};${esc(c.middleName)};${esc(c.title)};`);
    if (c.nickName) lines.push(`NICKNAME:${esc(c.nickName)}`);
    if (c.companyName || c.department) lines.push(`ORG:${esc(c.companyName)};${esc(c.department)}`);
    if (c.jobTitle) lines.push(`TITLE:${esc(c.jobTitle)}`);
    (c.emailAddresses || []).forEach((e, i) => e.address && lines.push(`EMAIL;TYPE=INTERNET${i === 0 ? ",PREF" : ""}:${e.address}`));
    (c.businessPhones || []).forEach(p => lines.push(`TEL;TYPE=WORK,VOICE:${p}`));
    (c.homePhones || []).forEach(p => lines.push(`TEL;TYPE=HOME,VOICE:${p}`));
    if (c.mobilePhone) lines.push(`TEL;TYPE=CELL:${c.mobilePhone}`);
    if (c.businessAddress && Object.values(c.businessAddress).some(Boolean)) lines.push(`ADR;TYPE=WORK:${adr(c.businessAddress)}`);
    if (c.homeAddress && Object.values(c.homeAddress).some(Boolean)) lines.push(`ADR;TYPE=HOME:${adr(c.homeAddress)}`);
    // Year 1604 marks a birthday without a year, the same way Apple exports it
    if (birthdayDate(c.birthday)) lines.push(`BDAY${birthdayHasYear(c.birthday) ? "" : ";X-APPLE-OMIT-YEAR=1604"}:${birthdayDate(c.birthday)}`);
    if (c.businessHomePage) lines.push(`URL:${c.businessHomePage}`);
    if (c.personalNotes) lines.push(`NOTE:${esc(c.personalNotes)}`);
    (c.categories || []).length && lines.push(`CATEGORIES:${(c.categories || []).map(esc).join(",")}`);
    lines.push("END:VCARD");
    return lines.join("\r\n");
  }).join("\r\n") + "\r\n";
}

const CSV_COLUMNS: Array<[string, (c: Contact) => string]> = [
  ["First Name", c => c.givenName || ""],
  ["Middle Name", c => c.middleName || ""],
  ["Last Name", c => c.surname || ""],
  ["Title", c => c.title || ""],
  ["Nickname", c => c.nickName || ""],
  ["E-mail Address", c => c.emailAddresses?.[0]?.address || ""],
  ["E-mail 2 Address", c => c.emailAddresses?.[1]?.address || ""],
  ["E-mail 3 Address", c => c.emailAddresses?.[2]?.address || ""],
  ["Mobile Phone", c => c.mobilePhone || ""],
  ["Business Phone", c => c.businessPhones?.[0] || ""],
  ["Home Phone", c => c.homePhones?.[0] || ""],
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
  ["Birthday", c => birthdayDate(c.birthday) || ""],
  ["Web Page", c => c.businessHomePage || ""],
  ["Notes", c => c.personalNotes || ""],
];

const csvCell = (v: string) => /[",;\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;

export function contactsToCsv(contacts: Contact[]): string {
  const header = CSV_COLUMNS.map(([name]) => csvCell(name)).join(",");
  const rows = contacts.map(c => CSV_COLUMNS.map(([, get]) => csvCell(get(c))).join(","));
  return [header, ...rows].join("\r\n") + "\r\n";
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
  home: ["Home Phone", "Telefon privat"],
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
  const get = (row: string[], idx: number) => idx >= 0 ? (row[idx] || "").trim() : "";
  return rows.slice(1).map(row => {
    const givenName = get(row, cols.first);
    const surname = get(row, cols.last);
    const emails = [get(row, cols.email1), get(row, cols.email2), get(row, cols.email3)].filter(Boolean);
    const displayName = get(row, cols.display) || [givenName, get(row, cols.middle), surname].filter(Boolean).join(" ") || get(row, cols.company) || emails[0] || "";
    const contact: Contact = { displayName, givenName, surname, middleName: get(row, cols.middle) || undefined, nickName: get(row, cols.nick) || undefined };
    if (get(row, cols.title)) contact.title = get(row, cols.title);
    if (emails.length) contact.emailAddresses = emails.map(address => ({ address, name: displayName }));
    if (get(row, cols.mobile)) contact.mobilePhone = get(row, cols.mobile);
    if (get(row, cols.business)) contact.businessPhones = [get(row, cols.business)];
    if (get(row, cols.home)) contact.homePhones = [get(row, cols.home)];
    if (get(row, cols.company)) contact.companyName = get(row, cols.company);
    if (get(row, cols.job)) contact.jobTitle = get(row, cols.job);
    if (get(row, cols.department)) contact.department = get(row, cols.department);
    const bAddr = { street: get(row, cols.bStreet), city: get(row, cols.bCity), state: get(row, cols.bState), postalCode: get(row, cols.bZip), countryOrRegion: get(row, cols.bCountry) };
    if (Object.values(bAddr).some(Boolean)) contact.businessAddress = bAddr;
    const hAddr = { street: get(row, cols.hStreet), city: get(row, cols.hCity), state: get(row, cols.hState), postalCode: get(row, cols.hZip), countryOrRegion: get(row, cols.hCountry) };
    if (Object.values(hAddr).some(Boolean)) contact.homeAddress = hAddr;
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

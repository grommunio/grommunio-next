import { beforeEach, describe, expect, it, vi } from "vitest";
import * as graph from "../graph";
import { getMessagesNextPage, getMessagesPage, searchMessages } from "../messages";

vi.mock("../graph", async importOriginal => ({
  ...await importOriginal<typeof import("../graph")>(),
  getPage: vi.fn(),
  getNextPage: vi.fn(),
}));

const getPage = vi.mocked(graph.getPage);
const getNextPage = vi.mocked(graph.getNextPage);
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const prefer = { Prefer: `outlook.timezone="${zone}"` };

beforeEach(() => {
  vi.resetAllMocks();
  getPage.mockResolvedValue({ value: [] });
  getNextPage.mockResolvedValue({ value: [] });
});

// The server reads received>=2024-01-01 as a day of the zone it is told
describe("search time zone", () => {
  it("names the local zone for a search in a folder", async () => {
    await getMessagesPage("inbox", { search: "received>=2024-01-01" });
    expect(getPage.mock.calls[0][1]).toMatchObject({ search: "\"received>=2024-01-01\"", headers: prefer });
  });

  it("names it for a search in all folders", async () => {
    await searchMessages("received<=2024-03-31");
    expect(getPage.mock.calls[0][1]).toMatchObject({ headers: prefer });
  });

  it("leaves a plain list alone", async () => {
    await getMessagesPage("inbox");
    expect(getPage.mock.calls[0][1]?.headers).toBeUndefined();
  });

  it("names it again on the next page of a search only", async () => {
    await getMessagesNextPage("https://graph.example.com/v1.0/me/messages?$search=%22a%22&$skip=50");
    await getMessagesNextPage("https://graph.example.com/v1.0/me/messages?%24search=%22a%22&%24skip=50");
    await getMessagesNextPage("https://graph.example.com/v1.0/me/mailFolders/inbox/messages?$top=50&$skip=50");
    expect(getNextPage.mock.calls.map(c => c[1])).toEqual([prefer, prefer, undefined]);
  });
});

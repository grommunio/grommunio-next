import { beforeEach, describe, expect, it, vi } from "vitest";
import * as graph from "../../../api/graph";
import { markFolderAsRead } from "../../../api/folders";
import { getSenderMessages } from "../../../api/messages";

vi.mock("../../../api/graph", async importOriginal => ({
  ...await importOriginal<typeof import("../../../api/graph")>(),
  batch: vi.fn(),
  getAll: vi.fn(),
  getPage: vi.fn(),
  getNextPage: vi.fn(),
}));

const api = vi.mocked(graph);
const ids = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ id: `m${from + i}` }));

beforeEach(() => vi.resetAllMocks());

describe("markFolderAsRead", () => {
  it("works through a large folder in rounds without the paging that reports cut off lists", async () => {
    // What was marked no longer matches, the next round starts behind it
    let done = 0;
    let offset = 0;
    const page = () => {
      const value = ids(offset, Math.min(500, 4500 - offset));
      offset += value.length;
      return { value, nextLink: offset < 4500 ? "next" : undefined };
    };
    api.getPage.mockImplementation(async () => { offset = done; return page(); });
    api.getNextPage.mockImplementation(async () => page());
    api.batch.mockImplementation(async requests => {
      done += requests.length;
      return requests.map(r => ({ id: r.id, status: 200 }));
    });
    expect(await markFolderAsRead("inbox")).toBe(4500);
    expect(api.batch.mock.calls.map(c => c[0].length)).toEqual([2000, 2000, 500]);
    expect(api.getAll).not.toHaveBeenCalled();
  });
});

describe("getSenderMessages", () => {
  it("follows the pages to the end", async () => {
    api.getPage.mockResolvedValue({ value: ids(0, 500), nextLink: "next" });
    api.getNextPage
      .mockResolvedValueOnce({ value: ids(500, 500), nextLink: "next" })
      .mockResolvedValueOnce({ value: ids(1000, 200) });
    expect(await getSenderMessages("inbox", "news@example.com")).toHaveLength(1200);
    expect(api.getAll).not.toHaveBeenCalled();
  });
});

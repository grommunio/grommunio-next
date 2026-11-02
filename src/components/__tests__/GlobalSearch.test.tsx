import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import GlobalSearch from "../layout/GlobalSearch";
import { SearchProvider, useGlobalSearch } from "../layout/SearchContext";

vi.mock("../../api/user", () => ({ searchPeople: vi.fn(async () => []) }));

const onSearch = vi.fn();
const onClear = vi.fn();
let navigate: ReturnType<typeof useNavigate>;

const Module = ({ placeholder }: { placeholder: string }) => {
  useGlobalSearch(placeholder, onSearch, onClear);
  navigate = useNavigate();
  const location = useLocation();
  return <output data-testid="url">{location.pathname + location.search}</output>;
};

const setup = (url: string, placeholder = "Search tasks") => render(
  <MemoryRouter initialEntries={[url]}>
    <SearchProvider>
      <GlobalSearch />
      <Module placeholder={placeholder} />
    </SearchProvider>
  </MemoryRouter>
);

const box = () => screen.getByRole("combobox") as HTMLInputElement;
const url = () => screen.getByTestId("url").textContent;

describe("GlobalSearch", () => {
  it("restores the search from the URL", () => {
    onSearch.mockClear();
    setup("/tasks/list?q=report");
    expect(box().value).toBe("report");
    expect(onSearch).toHaveBeenCalledWith("report");
  });

  it("keeps the search in the URL and ends it with Back", () => {
    onSearch.mockClear();
    onClear.mockClear();
    setup("/tasks/list");
    fireEvent.change(box(), { target: { value: "invoice" } });
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(onSearch).toHaveBeenCalledWith("invoice");
    expect(url()).toBe("/tasks/list?q=invoice");
    // Opening a result drops the parameter but not the search
    act(() => navigate("/tasks/list/1"));
    expect(box().value).toBe("invoice");
    act(() => navigate(-1));
    expect(onClear).not.toHaveBeenCalled();
    act(() => navigate(-1));
    expect(url()).toBe("/tasks/list");
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(box().value).toBe("");
  });

  it("clears with Escape and offers the query again later", () => {
    onClear.mockClear();
    window.localStorage.clear();
    setup("/tasks/list");
    fireEvent.change(box(), { target: { value: "budget" } });
    fireEvent.keyDown(box(), { key: "Enter" });
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(url()).toBe("/tasks/list");
    // The cleared box has the focus and lists the recent searches
    expect(screen.getByText("budget")).toBeInTheDocument();
  });

  it("leaves the empty box with Escape", () => {
    onClear.mockClear();
    setup("/tasks/list");
    box().focus();
    expect(document.activeElement).toBe(box());
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(document.activeElement).not.toBe(box());
    expect(onClear).not.toHaveBeenCalled();
  });

  it("keeps the typed text when the placeholder changes", () => {
    const view = setup("/tasks/list");
    fireEvent.change(box(), { target: { value: "draft" } });
    view.rerender(
      <MemoryRouter initialEntries={["/tasks/list"]}>
        <SearchProvider>
          <GlobalSearch />
          <Module placeholder="Aufgaben durchsuchen" />
        </SearchProvider>
      </MemoryRouter>
    );
    expect(box().value).toBe("draft");
    expect(box().placeholder).toBe("Aufgaben durchsuchen");
  });
});

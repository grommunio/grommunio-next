import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const script = join(process.cwd(), "scripts", "check-chunks.js");
const { staticImports, findCycles } = createRequire(import.meta.url)(script);

const dirs: string[] = [];

function chunks(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "chunks-"));
  dirs.push(dir);
  for (const [name, code] of Object.entries(files)) writeFileSync(join(dir, name), code);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("check-chunks", () => {
  it("reads the static imports of minified chunks", () => {
    const dir = chunks({
      "index-a.js": 'var x=1;import{_ as B}from"./helpers-b.js";import"./vendor-c.js";' +
        'const l=()=>import("./lazy-d.js");export{x as y};',
      "helpers-b.js": "export const _=1;",
      "vendor-c.js": 'import*as h from"./helpers-b.js";export*from"./helpers-b.js";' +
        'const important="x";const s=\'import a from "./index-a.js"\';',
      "lazy-d.js": 'import{y}from"./index-a.js";import x from"./missing.js";',
      "style.css": 'import "./index-a.js"',
    });
    const graph = staticImports(dir);
    expect(graph.get("index-a.js")).toEqual(["helpers-b.js", "vendor-c.js"]);
    expect(graph.get("helpers-b.js")).toEqual([]);
    expect(graph.get("lazy-d.js")).toEqual(["index-a.js"]);
    expect(graph.has("style.css")).toBe(false);
  });

  it("passes a build without a circle", () => {
    const dir = chunks({
      "index.js": 'import"./vendor.js";import"./helpers.js";const l=()=>import("./lazy.js");',
      "vendor.js": 'import"./helpers.js";',
      "helpers.js": "export const a=1;",
      // A circle through import() is none: both ends are loaded by then
      "lazy.js": 'import"./index.js";',
    });
    expect(findCycles(staticImports(dir))).toEqual([]);
    const run = spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("4 chunks, no import cycle");
  });

  it("fails on two library chunks that import each other", () => {
    const dir = chunks({
      "index.js": 'import{r}from"./react.js";',
      "react.js": 'import{c}from"./vendor.js";export const r=c;',
      "vendor.js": 'import{r}from"./react.js";export const c=r;',
    });
    expect(findCycles(staticImports(dir))).toEqual([["react.js", "vendor.js"]]);
    const run = spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("import cycle: react.js -> vendor.js -> react.js");
  });

  it("finds a circle of three and a chunk that imports itself", () => {
    const dir = chunks({
      "a.js": 'import"./b.js";',
      "b.js": 'import"./c.js";',
      "c.js": 'export{x}from"./a.js";',
      "self.js": 'import"./self.js";',
    });
    expect(findCycles(staticImports(dir))).toEqual([["a.js", "b.js", "c.js"], ["self.js"]]);
  });

  it("says so when there is no build", () => {
    const run = spawnSync(process.execPath, [script, join(tmpdir(), "no-such-build-dir")],
      { encoding: "utf8" });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("yarn build");
  });
});

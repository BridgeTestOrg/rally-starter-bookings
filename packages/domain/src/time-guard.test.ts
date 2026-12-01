/**
 * Source scan: no machine-time-zone-dependent Date calls in non-test source
 * under packages/domain/src and apps/api/src. It reads every file, so it also
 * checks code later features add.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { expect, test } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const SCANNED_DIRS = ["packages/domain/src", "apps/api/src"];
/** The one module allowed to read the real clock. */
const CLOCK_MODULE = "apps/api/src/clock.ts";

type Rule = { name: string; pattern: RegExp; exempt?: string };

const RULES: Rule[] = [
  {
    name: "local Date getter or setter",
    pattern: /\.(get|set)(FullYear|Month|Date|Day|Hours|Minutes|Seconds|Milliseconds)\s*\(/,
  },
  { name: "getTimezoneOffset", pattern: /\.getTimezoneOffset\s*\(/ },
  { name: "toLocale*String", pattern: /\.toLocale\w*String\s*\(/ },
  { name: "new Date(year, month, ...)", pattern: /new\s+Date\s*\([^()]*,/ },
  { name: "Date.parse", pattern: /\bDate\.parse\s*\(/ },
  { name: "new Date() with no argument", pattern: /new\s+Date\s*\(\s*\)/, exempt: CLOCK_MODULE },
  { name: "Date.now()", pattern: /\bDate\.now\s*\(/, exempt: CLOCK_MODULE },
];

export type Violation = { file: string; line: number; rule: string };

/** Scans one file's text; `file` is its repository-relative path. */
export function scanSource(file: string, text: string): Violation[] {
  const violations: Violation[] = [];
  text.split("\n").forEach((content, index) => {
    for (const rule of RULES) {
      if (rule.exempt === file) continue;
      if (rule.pattern.test(content)) violations.push({ file, line: index + 1, rule: rule.name });
    }
  });
  return violations;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts"))
    .map((entry) => join(entry.parentPath, entry.name));
}

function format(violations: Violation[]): string {
  return violations.map((v) => `${v.file}:${v.line} ${v.rule}`).join("\n");
}

test("non-test source uses only machine-time-zone-independent Date calls", () => {
  const files = SCANNED_DIRS.flatMap((dir) => sourceFiles(resolve(REPO_ROOT, dir)));
  expect(files.length).toBeGreaterThan(5);
  const violations = files.flatMap((path) =>
    scanSource(relative(REPO_ROOT, path).split("\\").join("/"), readFileSync(path, "utf8")),
  );
  expect(format(violations)).toBe("");
});

test("a forbidden call is reported with its file and line", () => {
  const text = 'const ok = instant.getUTCHours();\nconst bad = instant.getHours();\n';
  expect(scanSource("apps/api/src/example.ts", text)).toEqual([
    { file: "apps/api/src/example.ts", line: 2, rule: "local Date getter or setter" },
  ]);
});

test.each([
  ["instant.getDate()"],
  ["instant.setHours(0)"],
  ["instant.getTimezoneOffset()"],
  ["instant.toLocaleDateString()"],
  ["new Date(2026, 2, 8)"],
  ["Date.parse(text)"],
  ["new Date()"],
  ["Date.now()"],
])("flags %s outside the clock module", (snippet) => {
  expect(scanSource("apps/api/src/example.ts", snippet)).toHaveLength(1);
});

test.each([
  ["new Date(epochMs)"],
  ['new Date("2026-03-08T10:00:00-06:00")'],
  ["instant.getTime()"],
  ["instant.toISOString()"],
  ["Date.UTC(2026, 2, 8)"],
  ["instant.getUTCFullYear()"],
])("allows %s", (snippet) => {
  expect(scanSource("apps/api/src/example.ts", snippet)).toEqual([]);
});

test("the clock module may read the real clock", () => {
  expect(scanSource(CLOCK_MODULE, "export const realClock = () => new Date();")).toEqual([]);
});

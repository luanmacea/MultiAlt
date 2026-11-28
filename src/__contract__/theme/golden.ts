import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect } from "vitest";

/**
 * Golden files of the B13 contract (docs/gpl-rewrite/specs/B13-settings-theme.md).
 * A golden that does not exist yet is written as `<name>.actual.json` next to
 * it and the test fails: a new golden is always a deliberate rename after
 * checking it against the spec.
 */
export const FIXTURES_DIR = path.resolve(process.cwd(), "src/__contract__/theme/fixtures");

export function readFixture<T = unknown>(name: string): T {
  return JSON.parse(readFileSync(path.join(FIXTURES_DIR, name), "utf8")) as T;
}

export function expectGolden(name: string, actual: unknown): void {
  const file = path.join(FIXTURES_DIR, name);
  if (!existsSync(file)) {
    writeFileSync(file.replace(/\.json$/, ".actual.json"), `${JSON.stringify(actual, null, 2)}\n`);
    throw new Error(`golden ${name} does not exist; wrote ${name.replace(/\.json$/, ".actual.json")} for review`);
  }
  expect(actual).toEqual(JSON.parse(readFileSync(file, "utf8")));
}

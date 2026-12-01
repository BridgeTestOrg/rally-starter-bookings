import { readFileSync } from "node:fs";
import { type Court, parseCourtsFile } from "@rally/domain";

/**
 * Reads and validates the courts file once. Errors name the file and keep the
 * parser's court id and field; raw file content is never echoed.
 */
export function loadCourts(path: string): Court[] {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(`Cannot read courts file ${path}`, { cause: error });
  }

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Courts file ${path} is not valid JSON`);
  }

  try {
    return parseCourtsFile(json);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "is invalid";
    throw new Error(`Invalid courts file ${path}: ${reason}`);
  }
}

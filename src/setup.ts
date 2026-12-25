/** Reads the page state to check from text: command line flags, the GitHub Action's inputs and MCP arguments. */
import type { PageSetup } from "./types.js";

const MIN = 200, MAX = 4000;

/** "390x844" as a viewport. `name` is what the caller calls the option. */
export function parseViewport(value: string, name: string): NonNullable<PageSetup["viewport"]> {
  const [, width, height] = /^(\d{1,5})[x×](\d{1,5})$/i.exec(value.trim())?.map(Number) ?? [];
  if (!(width >= MIN && width <= MAX && height >= MIN && height <= MAX)) throw new Error(`${name} must be WIDTHxHEIGHT, each from ${MIN} to ${MAX}, such as 390x844, not "${value}".`);
  return { width, height };
}

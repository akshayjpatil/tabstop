/** Reads the page state to check from text: command line flags, the GitHub Action's inputs and MCP arguments. */
import type { PageSetup } from "./types.js";

const MIN = 200, MAX = 4000;

/** "390x844" as a viewport. `name` is what the caller calls the option. */
export function parseViewport(value: string, name: string): NonNullable<PageSetup["viewport"]> {
  const [, width, height] = /^(\d{1,5})[x×](\d{1,5})$/i.exec(value.trim())?.map(Number) ?? [];
  if (!(width >= MIN && width <= MAX && height >= MIN && height <= MAX)) throw new Error(`${name} must be WIDTHxHEIGHT, each from ${MIN} to ${MAX}, such as 390x844, not "${value}".`);
  return { width, height };
}

/** The part of the options that says how to bring the page into the state to check. Undefined when nothing was asked for. */
export function pageSetup({ device, viewport, waitFor, click, pressKeys }: PageSetup): PageSetup | undefined {
  const setup: PageSetup = { ...(device ? { device } : {}), ...(viewport ? { viewport } : {}), ...(waitFor ? { waitFor } : {}), ...(click?.length ? { click } : {}), ...(pressKeys ? { pressKeys } : {}) };
  return Object.keys(setup).length ? setup : undefined;
}

const plain = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
/** Shared pairs of letters, from 0 to 1: enough to find what a misspelt name was meant to be. */
function likeness(a: string, b: string): number {
  const pairs = (name: string) => { const s = name.replace(/ /g, ""); return new Set(Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2))); };
  const x = pairs(a), y = pairs(b);
  return 2 * [...x].filter(p => y.has(p)).length / (x.size + y.size || 1);
}

/** The exact name of a device from Playwright's list, whatever the case it was typed in. */
export function deviceName(devices: Record<string, unknown>, name: string): string {
  const wanted = plain(name), names = Object.keys(devices);
  const found = names.find(n => plain(n) === wanted);
  if (found) return found;
  const close = names.map(n => ({ n, score: likeness(plain(n), wanted) })).filter(c => c.score >= 0.5).sort((a, b) => b.score - a.score).slice(0, 4).map(c => c.n);
  throw new Error(`No device is called "${name}". ${close.length ? `Did you mean ${close.join(", ")}?` : "Examples: iPhone 15, Pixel 7, Galaxy S24, iPad Mini."} The names are those of Playwright's device list.`);
}
/** The device's exact name. Fails on an unknown one before any work is done. Without Playwright there is no list, and the audit itself says what is missing. */
export async function checkDevice(name: string | undefined): Promise<string | undefined> {
  if (name === undefined) return undefined;
  const playwright = await import("playwright-core").catch(() => null);
  return playwright ? deviceName(playwright.devices, name) : name;
}

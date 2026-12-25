/** What Chromium's accessibility tree tells assistive technology about a tab stop, beyond its role and name.
 *  This is the browser's side only. What a screen reader makes of it depends on the screen reader and its settings. */
import type { Exposed } from "./types.js";

/** The part of a DevTools protocol accessibility node used here. */
interface AXNode { role?: { value?: unknown }; description?: { value?: unknown }; value?: { value?: unknown }; properties?: { name: string; value: { value?: unknown } }[] }
export interface Markup { value: string | null; describable: boolean; current: string; position?: { index: number; of?: number };
  /** The contents of every field that this control's name, description or value can take in. Never to be reported: it is there to be
   *  taken out of what a screen reader said. Null when they cannot all be known. */
  typed: string[] | null }

/** Runs in the page on the focused element, so it must not reference anything outside its own body.
 *  Returns what the protocol leaves out (aria-current, position) and what may be repeated without giving away what someone typed. */
export function readMarkup(this: Element, description: string): Markup {
  const TYPED = 'textarea,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="searchbox"],[role="combobox"]:not(select),' +
    'input:not([type="button"],[type="submit"],[type="reset"],[type="checkbox"],[type="radio"],[type="range"],[type="image"],[type="hidden"])';
  // Read through the prototype, because a form's fields can replace its own properties.
  const attr = (name: string) => (Element.prototype.getAttribute.call(this, name) ?? "").trim();
  const is = (e: Element, selector: string) => Element.prototype.matches.call(e, selector), matches = (selector: string) => is(this, selector);
  const within = (e: Element, selector: string) => [...Element.prototype.querySelectorAll.call(e, selector)];
  /** This element and everything in it that can be typed into, across open shadow roots. */
  const slotted = (e: Element) => (e.localName === "slot" ? HTMLSlotElement.prototype.assignedElements.call(e, { flatten: true }) : []);
  const typed = (e: Element): Element[] => [...(is(e, TYPED) ? [e] : []), ...[...within(e, ":scope > *"), ...e.shadowRoot?.children ?? [], ...slotted(e)].flatMap(typed)];
  const contents = (e: Element) => ((e as HTMLInputElement).value || (e as HTMLElement).innerText || "").replace(/\s+/g, " ").trim();

  // A description takes in the text of what it points at, the contents of fields included.
  const root = Node.prototype.getRootNode.call(this) as Document | ShadowRoot;
  const referenced = (name: string) => attr(name).split(/\s+/).map(id => root.getElementById(id)).filter(e => !!e);
  const describedBy: Element[] = (this as any).ariaDescribedByElements ?? referenced("aria-describedby");
  // A closed shadow root cannot be looked into, so it may hold one.
  const closed = (e: Element) => e.localName.includes("-") && !e.shadowRoot;
  const filled = describedBy.some(e => typed(e).some(contents) || [e, ...within(e, "*")].some(closed));
  const own = matches(TYPED) ? contents(this) : "";
  const describable = !filled && !(own && description.replace(/\s+/g, " ").includes(own));

  // Only a chosen option or a number, never what can be typed into.
  let value: string | null = null;
  if (matches("select")) value = (this as HTMLSelectElement).multiple ? null : (this as HTMLSelectElement).selectedOptions[0]?.label ?? null;
  else if (matches('input[type="range"],[role="slider"],[role="spinbutton"],[role="scrollbar"],[role="progressbar"],[role="meter"]') && !typed(this).length)
    value = attr("aria-valuetext") || (matches("input") ? (this as HTMLInputElement).value : /^-?[\d.]+$/.exec(attr("aria-valuenow"))?.[0] ?? null);

  const around = [this, ...describedBy, ...referenced("aria-labelledby"), ...(this as HTMLInputElement).labels ?? []];
  // Dates, times and colours are spoken in words of their own, so they could not be recognised in speech.
  const reworded = 'input[type="date"],input[type="time"],input[type="month"],input[type="week"],input[type="datetime-local"],input[type="color"]';
  const unknown = matches("iframe") || around.some(e => [e, ...within(e, "*")].some(closed) || typed(e).some(t => is(t, reworded) && contents(t)));

  const whole = (name: string) => (/^[1-9]\d*$/.test(attr(name)) ? Number(attr(name)) : undefined);
  const index = whole("aria-posinset"), of = whole("aria-setsize");
  return { value, describable, current: attr("aria-current").toLowerCase(), ...(index ? { position: { index, ...(of ? { of } : {}) } } : {}),
    typed: unknown ? null : around.flatMap(typed).map(contents).filter(c => c) };
}

const STATES = ["expanded", "checked", "pressed", "selected", "disabled", "required", "invalid", "hasPopup", "readonly"];
/** Every control has these, so only "true" says anything. */
const ONLY_WHEN_TRUE = ["disabled", "required", "invalid", "readonly"];

const text = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
const flag = (v: unknown) => (String(v) === "true" ? true : String(v) === "false" ? false : text(v));

export function describeExposed(node: AXNode, markup: Markup): Exposed {
  const property = (name: string) => node.properties?.find(p => p.name === name)?.value.value;
  const states: Exposed["states"] = {};
  for (const name of STATES) {
    const value = property(name);
    if (value !== undefined && value !== "" && !(flag(value) === false && ONLY_WHEN_TRUE.includes(name))) states[name.toLowerCase()] = flag(value);
  }
  if (markup.current && markup.current !== "false") states.current = flag(markup.current);
  const description = markup.describable ? text(node.description?.value) : "", value = text(markup.value), level = Number(property("level"));
  return { states, ...(description ? { description } : {}), ...(value ? { value } : {}), ...(level > 0 ? { level } : {}), ...(markup.position ? { position: markup.position } : {}) };
}

const said = ([name, value]: [string, string | boolean]) => (value === true ? name : value === false ? `not ${name}` : `${name}: ${value}`);
/** Role and states in words, for comparing and for tables. */
export const describeStates = ({ states }: Exposed) => Object.entries(states).map(said);
/** Everything, in words. */
export function exposedText(e: Exposed): string {
  return [...describeStates(e), ...(e.value ? [`value "${e.value}"`] : []), ...(e.level ? [`level ${e.level}`] : []),
    ...(e.position ? [`${e.position.index}${e.position.of ? ` of ${e.position.of}` : " in its set"}`] : []), ...(e.description ? [`description "${e.description}"`] : [])].join(", ");
}

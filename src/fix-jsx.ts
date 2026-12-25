/** The fixes of fix.ts, for JSX and TSX source.
 *
 *  Babel is only used to locate elements. Fixes are text splices at source offsets, so
 *  every byte that is not being fixed stays exactly as written.
 *
 *  Only intrinsic elements (<img>, never <Image>) are touched: a component's props mean
 *  whatever its author chose. Whatever a spread or an expression decides at run time is
 *  left alone, with a TODO where that may hide a real gap. */
import { parse, type ParserPlugin } from "@babel/parser";
import { applySplices, clip, IMG_TODO_ATTR, languageTag, TEMPLATE_SYNTAX, UNLABELLABLE_INPUTS, type FixResult, type Splice } from "./fix.js";

/** A Babel AST node. Only the few fields read here are described. */
interface Node { type: string; start: number; end: number; loc: { start: { line: number } }; [key: string]: any; }

/** One intrinsic element and what its place in the file says about it. */
interface Element {
  node: Node;
  tag: string;
  /** Written attributes, with their position among all attributes and spreads. */
  attrs: { name: string; node: Node; at: number }[];
  /** Position of the last {...spread}, or -1. */
  spread: number;
  parent?: Element;
  /** Is, or sits inside, aria-hidden="true". */
  hidden: boolean;
  /** Whether it is inside any element, so that not just a caller decides what surrounds it. */
  nested: boolean;
  /** The nearest <label> around it. */
  label?: Label;
  /** Behind an expression such as {a && …}, counted from that <label>. */
  conditional: boolean;
  /** A component around it that may label it. */
  wrapper?: string;
}
interface Label { el: Element; controls: Element[]; }
type Text = "yes" | "maybe" | "no";

/** An attribute as React will see it: the last one written wins, unless a later spread overrides it. */
type Value =
  /** `attr` is there if it is written out as undefined or null, which renders nothing. */
  | { kind: "absent"; attr?: Node }
  /** A spread may supply or override it. `written` is there if it is also written out. */
  | { kind: "spread"; written?: Node }
  | { kind: "literal"; value: string | number | boolean; attr: Node; literal?: Node }
  | { kind: "expression"; attr: Node; expression: Node };

const PARSE_PLUGINS: ParserPlugin[][] = [
  ["jsx", "typescript", "decorators"],
  ["jsx", "typescript", "decorators-legacy"], // parameter decorators
  ["typescript", "decorators-legacy"], // a .ts file with <T>value casts, which JSX cannot hold
  ["jsx", "decorators-legacy"], // plain JavaScript that TypeScript's grammar reads differently
].map(plugins => [...plugins, "decoratorAutoAccessors"] as ParserPlugin[]);

/** Elements that neither take focus nor answer the keyboard by themselves. */
const STATIC_TAGS = new Set(("a div span p li ul ol dl dt dd table thead tbody tfoot tr td th section article header footer nav main aside figure figcaption " +
  "img svg g path i b em strong small pre code h1 h2 h3 h4 h5 h6").split(" "));
/** Components that only pass their children on. Any other may render a <label> around them. */
const PASSES_ON = /^(?:React\.)?(?:Fragment|StrictMode|Suspense|Profiler)$|Provider$/;

export function fixJsx(source: string): FixResult {
  if (source.startsWith("\uFEFF")) {
    const result = fixJsx(source.slice(1));
    return { ...result, output: "\uFEFF" + result.output };
  }
  const untouched = (todo: string) => ({ output: source, applied: [], todos: [todo] });
  let ast: ReturnType<typeof parse>;
  try { ast = parseSource(source); }
  catch (e) {
    const { message, loc } = e as Error & { loc?: { line: number } };
    return untouched(`${loc ? `line ${loc.line}: ` : ""}this could not be parsed as JSX/TSX (${message.replace(/\s*\(\d+:\d+\)$/, "").split("\n")[0]}). Nothing was changed: fix the syntax, or run the fix on the rendered HTML instead.`);
  }

  const { elements, labels, componentLabels } = collect(ast.program as unknown as Node, source);
  const splices: Splice[] = [];
  const applied: string[] = [];
  const todos: string[] = [];
  const lineComments = new Set((ast.comments ?? []).filter(c => c.type === "CommentLine").map(c => c.end));
  const labelledBy = labelIndex(labels, source);

  for (const el of elements) {
    const { tag, node } = el;
    const line = `line ${node.loc.start.line}: `;
    const done = (message: string) => applied.push(line + message);
    const todo = (message: string) => todos.push(line + message);
    const get = (name: string) => read(el, name);
    const additions: string[] = [];
    /** In place of what is written there, if anything is. */
    const put = (at: Value | undefined, text: string) => {
      if ((at?.kind === "literal" || at?.kind === "absent") && at.attr) splices.push({ start: at.attr.start, end: at.attr.end, text });
      else additions.push(text);
    };

    // 1. Document language.
    if (tag === "html") {
      const lang = get("lang");
      if (lang.kind === "spread" && !lang.written) todo("<html> has no lang of its own: make sure its {...spread} supplies one");
      else if (lang.kind === "absent" || (lang.kind === "literal" && !String(lang.value).trim())) {
        const language = declaredLanguage(el, elements);
        if (language) {
          const text = `lang="${language}"`;
          put(lang, text);
          done(`Added ${text} to <html> from the language the file already declares`);
        } else todo('<html> needs a lang attribute: add the language the page is written in, e.g. lang="en"');
      }
    }

    // 2. Image alt placeholders (flagged, not invented).
    if (tag === "img" && !el.hidden && !isDecorative(el)) {
      const alt = get("alt");
      const src = describeSource(el);
      if (alt.kind === "spread" && !alt.written) todo(`Image ${src} has no alt of its own: make sure its {...spread} supplies one`);
      else if (alt.kind === "absent") {
        if (["aria-label", "aria-labelledby", "title"].some(a => isNamed(get(a)))) todo(`Image ${src} has a name but no alt attribute: move that text into alt`);
        else {
          put(alt, 'alt=""');
          if (!el.attrs.some(a => a.name === "data-tabstop-todo")) additions.push(IMG_TODO_ATTR);
          done('Added an alt="" placeholder to <img>, flagged data-tabstop-todo');
          todo(`Image ${src} needs real alt text (placeholder alt="" inserted)`);
        }
      }
    }

    // 3. Form control names, taken only from the author's own placeholder.
    if (tag === "input" || tag === "select" || tag === "textarea") {
      const type = get("type");
      const exempt = tag === "input" && type.kind === "literal" && UNLABELLABLE_INPUTS.has(String(type.value).toLowerCase());
      const names = ["aria-label", "aria-labelledby", "title"].map(get);
      if (!exempt && !names.some(isNamed)) {
        const { text: labelled, reason } = labelStatus(el, labelledBy, componentLabels, source);
        const unsure = el.spread >= 0 ? "its {...spread} may supply one"
          : tag === "input" && type.kind === "expression" ? "its type is decided at run time"
          : reason;
        const placeholder = get("placeholder");
        if (labelled === "yes") { /* named by a <label> */ }
        else if (unsure) todo(`<${tag}>${describeField(el)} may have no accessible name, but ${unsure}: check, and add a visible <label> if it has none. Nothing was changed.`);
        else if (placeholder.kind === "literal" && typeof placeholder.value === "string" && placeholder.value.trim() && !TEMPLATE_SYNTAX.test(placeholder.value)) {
          // The value is copied as written, quotes and escapes included.
          const written = placeholder.attr.value as Node;
          const text = `aria-label=${source.slice(written.start, written.end)}`;
          put(names[0], text);
          done(`Added aria-label="${clip(placeholder.value)}" to <${tag}> from its placeholder (prefer a visible <label>)`);
          todo(`<${tag}> is named from its placeholder "${clip(placeholder.value)}": add a visible <label>, as a placeholder is often a poor name`);
        } else todo(`<${tag}>${describeField(el)} needs a human-written label`);
      }
    }

    // 4. Positive tabindex.
    const tabindex = get("tabindex");
    if (tabindex.kind === "literal" && isPositive(tabindex.value)) {
      const { attr } = tabindex;
      // Removing it would bring a spread's or an earlier attribute's value to life.
      if (el.spread < 0 && el.attrs.filter(a => a.name.toLowerCase() === "tabindex").length === 1 && isNativelyFocusable(el, elements)) {
        splices.push(removal(source, attr, lineComments));
        done(`Removed a positive tabIndex from <${clip(tag)}> — verify DOM order gives a logical tab sequence`);
      } else {
        splices.push({ start: attr.start, end: attr.end, text: `${attributeName(attr)}={0}` });
        done(`Set a positive tabIndex on <${clip(tag)}> to 0 — verify DOM order gives a logical tab sequence`);
      }
    } else if (tabindex.kind === "spread" && tabindex.written && isPositive(literalOf(tabindex.written))) {
      todo(`<${clip(tag)}> has a positive tabIndex that a later {...spread} may override: remove it or use 0`);
    } else if (tabindex.kind === "expression" && outcomes(tabindex.expression).some(e => isPositive(valueOf(e)))) {
      todo(`<${clip(tag)}> can get a positive tabIndex at run time: use 0 or -1`);
    }

    // 5. target=_blank rel hardening.
    if (tag === "a" || tag === "area") {
      const target = get("target"), rel = get("rel");
      const written = target.kind === "literal" ? String(target.value) : target.kind === "spread" && target.written ? String(literalOf(target.written)) : undefined;
      const blank = written?.toLowerCase() === "_blank"
        || (target.kind === "expression" && contains(target.expression, n => n.type === "StringLiteral" && n.value.toLowerCase() === "_blank"));
      const relText = rel.kind === "literal" ? rel.value : rel.kind === "spread" && rel.written ? literalOf(rel.written) : "";
      const tokens = String(relText ?? "").toLowerCase().split(/\s+/);
      // rel="opener" is a deliberate request for the link back, which noopener would cut.
      if (blank && rel.kind !== "expression" && !tokens.some(t => t === "opener" || t === "noopener" || t === "noreferrer")) {
        if (el.spread >= 0 || target.kind !== "literal") todo(`A link that can open a new tab may lack rel="noopener" (${el.spread >= 0 ? "a {...spread} is involved" : "its target is decided at run time"}): check it`);
        else {
          if (rel.kind !== "literal") put(rel, 'rel="noopener"');
          else splices.push(appendRel(rel.attr, rel.literal, String(rel.value)));
          done('Added rel="noopener" to a target="_blank" link');
        }
      }
    }

    // 6. Mouse-only click targets (2.1.1). A suggestion: the right element depends on what it does.
    if (isClickOnly(el)) {
      todo(`<${tag}> has onClick but no keyboard equivalent (WCAG 2.1.1): use <button type="button">, or <a href> if it navigates${el.spread >= 0 ? " (unless its {...spread} adds key handling)" : ""}`);
    }

    if (additions.length) {
      const opening = node.openingElement as Node;
      const at = Math.max((opening.typeArguments ?? opening.name).end, ...(opening.attributes as Node[]).map(a => a.end));
      splices.push({ start: at, end: at, text: additions.map(a => ` ${a}`).join("") });
    }
  }

  return { output: applySplices(source, splices), applied, todos };
}

// ---- parsing -----------------------------------------------------------

function parseSource(source: string) {
  // If none reads it, the grammar that got furthest names the likeliest mistake.
  let furthest: { pos?: number } | undefined;
  for (const plugins of PARSE_PLUGINS) {
    try { return parse(source, { sourceType: "unambiguous", allowReturnOutsideFunction: true, plugins }); }
    catch (e) { if (!furthest || ((e as { pos?: number }).pos ?? 0) > (furthest.pos ?? 0)) furthest = e as { pos?: number }; }
  }
  throw furthest;
}

const isNode = (value: unknown): value is Node => typeof (value as Node | null)?.type === "string";

/** Child nodes in source order, comments aside. */
function childrenOf(node: Node): Node[] {
  const children: Node[] = [];
  for (const key in node) {
    if (key === "leadingComments" || key === "trailingComments" || key === "innerComments") continue;
    const value = node[key];
    if (Array.isArray(value)) { for (const item of value) if (isNode(item)) children.push(item); }
    else if (isNode(value)) children.push(value);
  }
  return children.sort((a, b) => a.start - b.start);
}

/** Whether a node or anything under it matches. Iterative: long expression chains nest deeply. */
function contains(root: Node, matches: (node: Node) => boolean): boolean {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop()!;
    if (matches(node)) return true;
    stack.push(...childrenOf(node));
  }
  return false;
}

/** The intrinsic tag name, or undefined for a component, <a.b> or <a:b>. */
function intrinsicName(node: Node): string | undefined {
  const name = node.openingElement.name as Node;
  return name.type === "JSXIdentifier" && /^[a-z]/.test(name.name) ? name.name : undefined;
}

function jsxName(name: Node): string {
  if (name.type === "JSXNamespacedName") return `${name.namespace.name}:${name.name.name}`;
  return name.type === "JSXMemberExpression" ? `${jsxName(name.object)}.${name.property.name}` : name.name;
}
const attributeName = (attr: Node) => jsxName(attr.name);

function attributesOf(node: Node) {
  const attrs: Element["attrs"] = [];
  let spread = -1;
  (node.openingElement.attributes as Node[]).forEach((a, at) => {
    if (a.type === "JSXSpreadAttribute") spread = at;
    else attrs.push({ name: attributeName(a), node: a, at });
  });
  return { attrs, spread };
}

/** Every intrinsic element in source order, with the context the label and image rules need. */
function collect(program: Node, source: string) {
  const elements: Element[] = [];
  const labels: Label[] = [];
  /** htmlFor values given to components, which may well render a <label>. */
  const componentLabels = new Set<string>();
  type Context = Pick<Element, "parent" | "hidden" | "nested" | "label" | "conditional" | "wrapper">;
  const stack: [Node, Context][] = [[program, { hidden: false, nested: false, conditional: false }]];
  while (stack.length) {
    const [node, context] = stack.pop()!;
    let inner = context;
    if (node.type === "JSXElement") {
      const tag = intrinsicName(node);
      const { attrs, spread } = attributesOf(node);
      const el: Element = { node, tag: tag ?? jsxName(node.openingElement.name), attrs, spread, ...context };
      if (tag === undefined) {
        const htmlFor = keyOf(read(el, "htmlfor"), source);
        if (htmlFor) componentLabels.add(htmlFor);
        inner = { ...context, nested: true, ...(PASSES_ON.test(el.tag) ? {} : { wrapper: el.tag }) };
      } else {
        elements.push(el);
        const hidden = read(el, "aria-hidden");
        el.hidden ||= hidden.kind === "literal" && String(hidden.value).toLowerCase() === "true";
        inner = { ...context, parent: el, nested: true, hidden: el.hidden };
        if (tag === "label") {
          const label = { el, controls: [] };
          labels.push(label);
          inner = { ...inner, label, conditional: false };
        } else if (context.label && ["button", "input", "meter", "output", "progress", "select", "textarea"].includes(tag)) {
          context.label.controls.push(el);
        }
      }
    } else if (node.type === "JSXExpressionContainer") inner = { ...context, conditional: true };
    // An element passed as a prop is rendered wherever the receiver likes.
    else if (node.type === "JSXAttribute") inner = { hidden: false, nested: false, conditional: false, wrapper: context.wrapper };
    const children = childrenOf(node);
    for (let i = children.length - 1; i >= 0; i--) stack.push([children[i], inner]);
  }
  return { elements, labels, componentLabels };
}

// ---- attribute values --------------------------------------------------

/** See through parentheses and TypeScript's annotations, which change nothing at run time. */
function unwrap(node: Node): Node {
  while (["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "TSTypeAssertion", "ParenthesizedExpression"].includes(node.type)) node = node.expression;
  return node;
}

/** The expression of an attribute value: a string literal, or what is inside { }. */
const expressionOf = (attr: Node): Node => unwrap(attr.value.type === "JSXExpressionContainer" ? attr.value.expression : attr.value);

/** The value written in the source, or undefined if only running the code tells. */
function literalOf(attr: Node): string | number | boolean | undefined {
  return attr.value ? valueOf(expressionOf(attr)) : true;
}

function valueOf(e: Node): string | number | boolean | undefined {
  if (e.type === "StringLiteral" || e.type === "NumericLiteral" || e.type === "BooleanLiteral") return e.value;
  if (e.type === "TemplateLiteral" && !e.expressions.length) return e.quasis[0].value.cooked ?? undefined;
  if (e.type === "UnaryExpression" && /^[-+]$/.test(e.operator) && e.argument.type === "NumericLiteral") return e.operator === "-" ? -e.argument.value : e.argument.value;
  return undefined;
}

/** What an expression can come to: the branches of a ? b : c and of a && b, but not what they test. */
function outcomes(expression: Node): Node[] {
  const found: Node[] = [], stack = [expression];
  while (stack.length) {
    const e = unwrap(stack.pop()!);
    if (e.type === "ConditionalExpression") stack.push(e.consequent, e.alternate);
    else if (e.type === "LogicalExpression") stack.push(e.right, ...(e.operator === "&&" ? [] : [e.left]));
    else found.push(e);
  }
  return found;
}

/** React spells them tabIndex and htmlFor; other JSX runtimes, tabindex. */
function read(el: Element, name: string): Value {
  const caseless = name === "tabindex" || name === "htmlfor";
  const found = el.attrs.filter(a => (caseless ? a.name.toLowerCase() : a.name) === name || (name === "htmlfor" && a.name === "for")).at(-1);
  if (!found || found.at < el.spread) return el.spread >= 0 ? { kind: "spread", written: found?.node } : { kind: "absent" };
  const attr = found.node;
  const value = literalOf(attr);
  if (value === undefined) {
    const expression = expressionOf(attr);
    if (expression.type === "NullLiteral" || (expression.type === "Identifier" && expression.name === "undefined")) return { kind: "absent", attr };
    return { kind: "expression", attr, expression };
  }
  return { kind: "literal", value, attr, literal: attr.value ? expressionOf(attr) : undefined };
}

/** Whether an attribute gives a name: some text, or an expression that may. */
const isNamed = (v: Value) => v.kind === "expression" || (v.kind === "literal" && Boolean(String(v.value).trim()))
  || (v.kind === "spread" && v.written !== undefined && Boolean(String(literalOf(v.written) ?? "x").trim()));

/** Identifies an id or htmlFor: by value if written out, else by the expression's text. */
function keyOf(v: Value, source: string): string | undefined {
  if (v.kind === "literal") return `=${v.value}`;
  return v.kind === "expression" ? source.slice(v.expression.start, v.expression.end).replace(/\s+/g, "") : undefined;
}

const isPositive = (value: unknown) => typeof value === "number" ? value >= 1 : typeof value === "string" && /^[\t\n\f\r ]*\+?0*[1-9]/.test(value);

// ---- source editing ----------------------------------------------------

/** Delete an attribute along with the whitespace in front of it. */
function removal(source: string, { start, end }: Node, lineComments: Set<number | null | undefined>): Splice {
  let from = start;
  while (/\s/.test(source[from - 1])) from--;
  // Joining onto a // comment would swallow what follows.
  if (lineComments.has(from)) from = start;
  return { start: from, end, text: from === start || /[\s/>]/.test(source[end]) ? "" : " " };
}

function appendRel(attr: Node, literal: Node | undefined, value: string): Splice {
  // Inside the closing quote or backtick, leaving the tokens as written.
  if (literal?.type === "StringLiteral" || literal?.type === "TemplateLiteral") return { start: literal.end - 1, end: literal.end - 1, text: value.trim() ? " noopener" : "noopener" };
  return { start: attr.start, end: attr.end, text: 'rel="noopener"' };
}

// ---- element rules -----------------------------------------------------

/** As in fix.ts: xml:lang, Content-Language or og:locale, never a default. Only <meta> tags
 *  that <html> always renders count. */
function declaredLanguage(root: Element, elements: Element[]): string | undefined {
  const literal = (el: Element, name: string) => { const v = read(el, name); return v.kind === "literal" ? String(v.value) : undefined; };
  const inRoot = (el: Element) => {
    if (el.conditional) return false;
    let at = el.parent;
    while (at && at !== root) at = at.parent;
    return at === root;
  };
  const meta = (key: string, value: string) =>
    elements.find(el => el.tag === "meta" && inRoot(el) && literal(el, key)?.toLowerCase() === value);
  return languageTag([literal(root, "xml:lang") ?? literal(root, "xmlLang"),
    ...[meta("httpEquiv", "content-language"), meta("property", "og:locale")].map(el => el && literal(el, "content"))]);
}

function isDecorative(el: Element): boolean {
  const role = read(el, "role"), hidden = read(el, "aria-hidden");
  if (role.kind === "expression" || hidden.kind === "expression") return true;
  return role.kind === "literal" && /^(presentation|none)$/i.test(String(role.value).trim().split(/\s+/)[0]);
}

/** Whether something inside a <label> gives it text. A component may or may not. */
function textOf(label: Node): Text {
  let text: Text = "no";
  const stack = [label];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.type === "JSXText") { if (node.value.trim()) return "yes"; continue; }
    if (node.type === "JSXExpressionContainer") {
      const e = unwrap(node.expression);
      if (e.type === "JSXEmptyExpression" || e.type === "BooleanLiteral" || e.type === "NullLiteral" || (e.type === "StringLiteral" && !e.value.trim())) continue;
      // {t("name")} is text; {show && <span/>} is as good as what it renders.
      if (!contains(e, n => n.type === "JSXElement" || n.type === "JSXFragment")) return "yes";
    }
    if (node.type === "JSXElement") {
      const tag = intrinsicName(node);
      if (tag === "script" || tag === "style" || tag === "select" || tag === "textarea" || tag === "datalist") continue;
      const el = { node, tag: tag ?? "", ...attributesOf(node) } as Element;
      if (isNamed(read(el, "aria-label")) || (tag === "img" && isNamed(read(el, "alt"))) || el.attrs.some(a => a.name === "dangerouslySetInnerHTML")) return "yes";
      if (tag === undefined || el.spread >= 0) text = "maybe";
      stack.push(...node.children);
      continue;
    }
    stack.push(...childrenOf(node));
  }
  return text;
}

/** <label>s that point at a control, by the id they name. */
function labelIndex(labels: Label[], source: string) {
  const byId = new Map<string, Text>();
  const text = new Map<Label, Text>();
  for (const label of labels) {
    text.set(label, textOf(label.el.node));
    const htmlFor = read(label.el, "htmlfor");
    const key = keyOf(htmlFor, source);
    if (key && byId.get(key) !== "yes") byId.set(key, text.get(label)!);
  }
  return { byId, text };
}

/** Whether a <label> names a control: "maybe" (with why) if this file cannot tell. */
function labelStatus(el: Element, labels: ReturnType<typeof labelIndex>, componentLabels: Set<string>, source: string): { text: Text; reason?: string } {
  const unsure = (reason: string) => ({ text: "maybe" as const, reason });
  const around = el.label;
  if (around && read(around.el, "htmlfor").kind === "absent") {
    const text = labels.text.get(around)!;
    const first = around.controls[0] === el;
    if (text === "yes" && first) return { text: "yes" };
    if (text === "maybe" && first) return unsure("the <label> around it may supply one");
    // Only the first control of a <label> is named, but an expression may leave this one first.
    if (!first && text !== "no" && (el.conditional || around.controls[0].conditional)) return unsure("the <label> around it may supply one");
  }
  const id = read(el, "id"), key = keyOf(id, source);
  const pointed = key ? labels.byId.get(key) : undefined;
  if (pointed === "yes") return { text: "yes" };
  if (pointed === "maybe" || (key && componentLabels.has(key))) return unsure("a label pointing at its id may supply one");
  if (around && read(around.el, "htmlfor").kind === "spread") return unsure("the <label> around it may supply one");
  // An aria-label would replace the name that a <label> gives it, and that <label> can be in another file.
  if (id.kind !== "absent") return unsure("a <label> may point at its id, perhaps from another file");
  if (el.wrapper) return unsure(`<${clip(el.wrapper)}> around it may supply a label`);
  if (!el.nested) return unsure("whatever renders this component may wrap it in a <label>");
  return { text: "no" };
}

function isNativelyFocusable(el: Element, elements: Element[]): boolean {
  const has = (name: string) => { const v = read(el, name); return v.kind === "expression" || (v.kind === "literal" && v.value !== false); };
  switch (el.tag) {
    case "button": case "input": case "select": case "textarea": case "iframe": return true;
    case "a": case "area": return has("href") || has("xlinkHref");
    case "audio": case "video": return has("controls");
    case "summary": return el.parent?.tag === "details" && elements.find(e => e.tag === "summary" && e.parent === el.parent) === el;
    default: return false;
  }
}

function isClickOnly(el: Element): boolean {
  if (!STATIC_TAGS.has(el.tag) || el.hidden) return false;
  const written = (name: string) => el.attrs.some(a => a.name.toLowerCase() === name.toLowerCase());
  if (!written("onClick") || (el.tag === "a" && written("href"))) return false;
  if (["onKeyDown", "onKeyUp", "onKeyPress", "onKeyDownCapture", "onKeyUpCapture"].some(written)) return false;
  if (written("role") && written("tabIndex")) return false;
  const role = read(el, "role");
  return !(role.kind === "literal" && /^(presentation|none)$/.test(String(role.value)));
}

function describeSource(el: Element): string {
  const attr = read(el, "src");
  const src = attr.kind === "literal" ? String(attr.value) : "";
  if (!src) return attr.kind === "expression" ? "with a computed src" : "with no src";
  return `"${src.length > 100 ? `${src.slice(0, 100)}…` : src}"`;
}

function describeField(el: Element): string {
  const [id, name] = ["id", "name"].map(a => { const v = read(el, a); return v.kind === "literal" ? String(v.value) : ""; });
  return `${id ? ` #${clip(id)}` : ""}${name ? ` name="${clip(name)}"` : ""}`;
}

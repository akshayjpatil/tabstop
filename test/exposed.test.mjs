import { before, test } from "node:test";
import assert from "node:assert/strict";
import { auditHtmlBrowser } from "../dist/browser.js";
import { diffFailures, diffKeyboard, toDiffMarkdown } from "../dist/diff.js";
import { describeExposed, exposedText } from "../dist/exposed.js";
import { toMarkdown } from "../dist/report.js";
import { skipReason } from "./chromium.mjs";

const page = body => `<!doctype html><html lang="en"><head><title>Test page</title></head><body><main><h1>x</h1>${body}</main></body></html>`;
let unavailable;
before(async () => { try { await auditHtmlBrowser(page("<button>Go</button>")); } catch (e) { unavailable = skipReason(e); } });
const browserTest = (name, fn) => test(name, async t => (unavailable ? t.skip(unavailable) : fn(t)));
/** What is exposed at each stop, by name. */
const walk = async body => Object.fromEntries((await auditHtmlBrowser(page(body))).tabOrder.map(s => [s.name, s.exposed]));

browserTest("states, descriptions, levels and positions are read at each stop", async () => {
  const e = await walk(`<button aria-expanded="false" aria-haspopup="menu" aria-describedby="d">Menu</button><p id="d">Opens the  site menu</p>
    <button>Plain</button><button title="More about it" aria-pressed="mixed">Bold</button><input type="checkbox" aria-label="News" checked><input type="checkbox" aria-label="Ads">
    <input aria-label="City" required aria-invalid="true"><input aria-label="Fixed" readonly><div role="button" tabindex="0" aria-disabled="true">Off</div>
    <a href="/a" aria-current="page">Here</a><a href="/b" aria-current="false">There</a>
    <div role="tree" aria-label="t"><div role="treeitem" tabindex="0" aria-level="2" aria-posinset="3" aria-setsize="9" aria-selected="true">Node</div></div>`);
  assert.deepEqual(e.Menu, { states: { expanded: false, haspopup: "menu" }, description: "Opens the site menu" });
  assert.deepEqual(e.Plain, { states: {} });
  assert.deepEqual(e.Bold, { states: { pressed: "mixed" }, description: "More about it" });
  assert.deepEqual([e.News.states, e.Ads.states], [{ checked: true }, { checked: false }]);
  assert.deepEqual([e.City.states, e.Fixed.states, e.Off.states], [{ required: true, invalid: true }, { readonly: true }, { disabled: true }]);
  assert.deepEqual([e.Here.states, e.There.states], [{ current: "page" }, {}]);
  assert.deepEqual(e.Node, { states: { selected: true }, level: 2, position: { index: 3, of: 9 } });
});

browserTest("values are given for choices and numbers", async () => {
  const e = await walk(`<select aria-label="Size"><option>Small<option selected>Large</select><input type="range" min="0" max="10" value="3" aria-label="Volume">
    <div role="slider" tabindex="0" aria-label="Rating" aria-valuenow="5" aria-valuetext="five stars"></div><div role="spinbutton" tabindex="0" aria-label="Count" aria-valuenow="7"></div>`);
  assert.deepEqual(Object.values(e).map(x => x.value), ["Large", "3", "five stars", "7"]);
});

browserTest("nothing someone typed is ever repeated, wherever the browser puts it", async () => {
  const S = "s3cret";
  const r = await auditHtmlBrowser(page(`<input aria-label="A" value="${S}"><input type="password" aria-label="B" value="${S}"><textarea aria-label="C">${S}</textarea>
    <input type="number" aria-label="D" value="90210"><div contenteditable role="spinbutton" aria-label="E" aria-valuenow="90210" aria-valuetext="${S}">${S}</div>
    <input role="combobox" aria-label="F" aria-expanded="false" value="${S}"><div role="combobox" tabindex="0" aria-label="G">${S}</div>
    <div role="spinbutton" tabindex="0" aria-label="H" aria-valuetext="${S}"><input tabindex="-1" aria-label="h" value="${S}"></div>
    <p id="d1">Remind me <input aria-label="I" value="${S}"> days before</p><button aria-describedby="d1">J</button><button aria-describedby="p">K</button><input id="p" aria-label="L" value="${S}">
    <button aria-labelledby="own p" id="own">M</button><p id="d2">Note <span contenteditable aria-label="N" role="textbox">${S}</span></p><button aria-describedby="d2">O</button>
    <x-field id="x"></x-field><button aria-describedby="x">P</button><input aria-label="Q" title="You typed ${S}" value="${S}">
    <x-closed id="y"></x-closed><button aria-describedby="y">T</button>
    <x-slot><textarea tabindex="-1" aria-label="w">${S}</textarea></x-slot>
    <button aria-describedby="empty">R</button><p id="empty">Fill in <input aria-label="S"> first</p>
    <script>customElements.define("x-field", class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = '<input tabindex="-1" aria-label="x">'; this.shadowRoot.firstChild.value = "${S}"; } });
      customElements.define("x-closed", class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "closed" }).innerHTML = '<input tabindex="-1" aria-label="y" value="${S}">'; } });
      customElements.define("x-slot", class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = '<button aria-describedby="sd">V</button><span id="sd"><slot></slot></span>'; } });</script>`));
  assert.equal(r.tabOrder.length, 21);
  assert.ok(r.tabOrder.every(s => s.exposed), "every stop was read");
  const shown = r.tabOrder.map(({ name, exposed }) => ({ name, exposed }));
  assert.doesNotMatch(JSON.stringify(shown), /s3cret|90210|•/);
  assert.deepEqual(r.tabOrder.filter(s => s.exposed.value).map(s => s.name), []);
  // An empty field gives nothing away, so a description that takes one in is kept.
  assert.equal(r.tabOrder.find(s => s.name === "R").exposed.description, "Fill in S first");
});

browserTest("a form whose fields replace its own properties is still read", async () => {
  const e = await walk('<form tabindex="0" aria-label="Form" aria-current="step"><input name="matches" aria-label="m"><input name="getAttribute" aria-label="g"></form>');
  assert.deepEqual(e.Form?.states, { current: "step" });
  const odd = await walk('<button aria-describedby="f">Name kept</button><form id="f"><input name="localName" tabindex="-1" aria-label="m"></form>');
  assert.ok("Name kept" in odd && odd["Name kept"] === undefined, "what could not be read is absent");
});

const stop = (name, exposed, extra = {}) => ({ index: 1, tag: "button", role: "button", name, selector: "#a", tabindex: null, focusVisible: true, ...(exposed ? { exposed } : {}), ...extra });
const report = (...tabOrder) => ({ tool: "tabstop", version: "0", target: "t", mode: "browser", timestamp: "now", score: 100, summary: { critical: 0, serious: 0, moderate: 0, minor: 0, total: 0 },
  byRule: [], causes: [], issues: [], notes: [], structure: { headings: [], landmarks: [] }, walkEnd: "complete", tabOrder });

test("the report's table shows what is exposed only when there is something, with page text escaped", () => {
  const plain = toMarkdown(report(stop("Go", { states: {} })));
  assert.match(plain, /\| # \| Element \| Name \| Focus visible \|\n/);
  assert.doesNotMatch(plain, /exposed/);
  const rich = toMarkdown(report(stop("Go", { states: { expanded: false, haspopup: "menu" }, value: "Two", level: 2, position: { index: 1, of: 3 }, description: "a | b <i>" }), stop("B", { states: {} })));
  assert.ok(rich.includes('| yes | not expanded, haspopup: menu, value "Two", level 2, 1 of 3, description "a \\| b \\<i\\>" |'), rich);
  assert.ok(rich.includes("| B | yes | — |"));
  assert.doesNotMatch(rich, /announce/i);
  assert.equal(exposedText({ states: { checked: true }, position: { index: 4 } }), "checked, 4 in its set");
});

test("diff reports a role or state that changed, without failing", () => {
  const d = diffKeyboard(report(stop("Menu", { states: { expanded: false } })), report(stop("Menu", { states: {} }, { role: "link" })));
  assert.deepEqual(d.restated, [{ index: 1, name: "Menu", selector: "#a", from: "role button, not expanded", to: "role link" }]);
  assert.deepEqual(diffFailures(d), []);
  const md = toDiffMarkdown(d);
  assert.match(md, /Role or states changed[^\n]*\(1\)/);
  assert.match(md, /✅/);
});

test("diff stays quiet when nothing changed, when only text did, or when a side could not be read", () => {
  const same = { states: { expanded: false } };
  for (const [a, b] of [[stop("A", same), stop("A", same)], [stop("A", { ...same, description: "x" }), stop("A", { ...same, description: "y", value: "2" })],
    [stop("A", same), stop("A")], [stop("A"), stop("A", same)], [stop("A", same, { role: null }), stop("A", same, { role: null, tag: "summary" })]]) {
    const d = diffKeyboard(report(a), report(b));
    assert.deepEqual(d.restated, []);
    assert.doesNotMatch(toDiffMarkdown(d), /Role or states/);
  }
});

test("a state the browser leaves unset is not made up", () => {
  const markup = { value: null, describable: true, current: "" };
  assert.deepEqual(describeExposed({ properties: [{ name: "invalid", value: { value: "false" } }, { name: "hasPopup", value: { value: "" } }, { name: "checked", value: {} }] }, markup), { states: {} });
  assert.deepEqual(describeExposed({ description: { value: "d" } }, { ...markup, describable: false }), { states: {} });
});

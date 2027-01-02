/** Nested tab panels: a tablist whose panel holds another tablist.
 *
 *  To add a case: build the page with nested(), changing only the part under test, audit it, and check both the order of
 *  the stops and what is reported. Give every broken page a working twin, so that a check that fires on everything fails too.
 *
 *  tabstop presses Tab, not the arrow keys, so only the panels on screen are walked. Use `click` to open another tab first.
 *
 *  Good first issue: inner tabs in a web component. Put a custom element with an open shadow root in the outer panel, with the
 *  inner tablist inside it. Check that the tabs are walked in order, and that the inner tablist is reported when none of its
 *  tabs can be focused. Selectors then cross the shadow root, as in "x-tabs >>> #i1".
 *  Define the element in a script of its own: nested({ inner: "<x-tabs></x-tabs>", panels: "", script: SCRIPT + "<script>...</script>" }).
 *
 *  Run with: npm run build && TABSTOP_CHROMIUM_PATH=/path/to/chrome node --test test/nested-tabs.test.mjs */
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { auditHtmlBrowser } from "../dist/browser.js";
import { diffFailures, diffKeyboard } from "../dist/diff.js";
import { auditHtml } from "../dist/engine.js";
import { skipReason } from "./chromium.mjs";

/** Arrow keys, clicks and roving tabindex for every tablist. Each one handles only its own tabs, not those of a tablist inside its panels. */
const SCRIPT = `<script>
  for (const list of document.querySelectorAll("[role=tablist]")) {
    const tabs = [...list.querySelectorAll("[role=tab]")].filter(t => t.closest("[role=tablist]") === list);
    const select = tab => tabs.forEach(t => {
      t.tabIndex = t === tab ? 0 : -1;
      t.setAttribute("aria-selected", t === tab);
      document.getElementById(t.getAttribute("aria-controls")).hidden = t !== tab;
    });
    tabs.forEach((tab, i) => {
      tab.addEventListener("click", () => select(tab));
      tab.addEventListener("keydown", e => {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
        if (step) { const next = tabs[(i + step + tabs.length) % tabs.length]; select(next); next.focus(); }
      });
    });
  }</script>`;
const OUTER = `<div id="outer" role="tablist" aria-label="Account"><button id="o1" role="tab" aria-selected="true" aria-controls="op1">Profile</button>
  <button id="o2" role="tab" aria-selected="false" aria-controls="op2" tabindex="-1">Billing</button></div>`;
const INNER = `<div id="inner" role="tablist" aria-label="Profile"><button id="i1" role="tab" aria-selected="true" aria-controls="ip1">Name</button>
  <button id="i2" role="tab" aria-selected="false" aria-controls="ip2" tabindex="-1">Photo</button></div>`;
const INNER_PANELS = `<div id="ip1" role="tabpanel" aria-labelledby="i1"><button id="save">Save name</button></div>
  <div id="ip2" role="tabpanel" aria-labelledby="i2" hidden><button id="upload">Upload</button></div>`;
/** No tab can be focused, which is the bug: Tab goes past the whole tablist. */
const unfocusable = tablist => tablist.replace(/ tabindex="-1"/g, "").replace(/role="tab"/g, 'role="tab" tabindex="-1"');
/** `panel` is for the attributes of the outer panel, which the ARIA Authoring Practices Guide makes a tab stop in some cases. */
const nested = ({ outer = OUTER, inner = INNER, panels = INNER_PANELS, panel = "", script = SCRIPT } = {}) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Account</title>
  <style>button, [role=tab] { display: inline-block; min-width: 40px; min-height: 30px; margin: 4px } .p { cursor: pointer }</style></head><body><main><h1>Account</h1>
  ${outer}
  <div id="op1" role="tabpanel" aria-labelledby="o1" ${panel}>${inner}${panels}</div>
  <div id="op2" role="tabpanel" aria-labelledby="o2" hidden><button id="pay">Pay</button></div>
  <button id="after">After</button>${script}</main></body></html>`;

let unavailable = null;
before(async () => {
  try { await auditHtmlBrowser("<button>Go</button>"); } catch (e) { unavailable = skipReason(e); }
});
function browserTest(name, fn) {
  test(name, { timeout: 90_000 }, async t => unavailable ? t.skip(unavailable) : fn(t));
}
const order = report => report.tabOrder.map(s => s.selector);
/** What the keyboard checks reported, as "rule selector". */
const reported = report => report.issues.filter(i => /^keyboard-/.test(i.rule)).map(i => `${i.rule} ${i.selector}`).sort();

test("DOM mode: each tablist is one stop, outer before inner, and hidden panels are left out", async () => {
  assert.deepEqual(order(await auditHtml(nested())), ["#o1", "#i1", "#save", "#after"]);
  assert.deepEqual(order(await auditHtml(nested({ panel: 'tabindex="0"' }))), ["#o1", "#op1", "#i1", "#save", "#after"]);
});

browserTest("working nested tabs are walked from the outside in, with nothing reported", async () => {
  for (const [panel, stops] of [["", ["#o1", "#i1", "#save", "#after"]], ['tabindex="0"', ["#o1", "#op1", "#i1", "#save", "#after"]]]) {
    const r = await auditHtmlBrowser(nested({ panel }));
    assert.deepEqual([order(r), reported(r), r.walkEnd], [stops, [], "complete"]);
  }
});

browserTest("a click opens another tab at either level, and its panel is walked", async () => {
  const inner = await auditHtmlBrowser(nested(), { click: ["#i2"] }), outer = await auditHtmlBrowser(nested(), { click: ["#o2"] });
  // The walk goes on from what was clicked, and comes round to the rest.
  assert.deepEqual([order(inner).sort(), reported(inner)], [["#after", "#i2", "#o1", "#upload"], []]);
  assert.deepEqual([order(outer).sort(), reported(outer)], [["#after", "#o2", "#pay"], []]);
});

browserTest("an unreachable tablist is reported at its own level only", async () => {
  assert.deepEqual(reported(await auditHtmlBrowser(nested({ inner: unfocusable(INNER), script: "" }))), ["keyboard-unreachable #inner"]);
  assert.deepEqual(reported(await auditHtmlBrowser(nested({ outer: unfocusable(OUTER), script: "" }))), ["keyboard-unreachable #outer"]);
});

browserTest("an unreachable inner tablist is reported when the panel around it is a tab stop", async () => {
  assert.deepEqual(reported(await auditHtmlBrowser(nested({ panel: 'tabindex="0"', inner: unfocusable(INNER), script: "" }))), ["keyboard-unreachable #inner"]);
});

browserTest("a mouse-only control is reported when the panel around it is a tab stop", async () => {
  const panels = '<div id="ip1" role="tabpanel" aria-labelledby="i1" tabindex="0"><p>Text</p><div id="mouse" class="p" onclick="go()">Edit</div></div><div id="ip2" hidden></div>';
  assert.deepEqual(reported(await auditHtmlBrowser(nested({ panels }))), ["keyboard-unreachable #mouse"]);
});

// Accordion-like widgets put every panel right after its tab, inside the tablist.
const wrapped = (outerTab, inside) => `<div id="outer" role="tablist" aria-label="Account"><button id="o1" role="tab" ${outerTab} aria-selected="true" aria-controls="op1">Profile</button>
  <div id="op1" role="tabpanel" aria-labelledby="o1">${inside}</div></div>`;
const only = (outerTab, inside) => nested({ outer: wrapped(outerTab, inside), inner: "", panels: "", script: "" }).replace(/<div id="op1" role="tabpanel" aria-labelledby="o1" ><\/div>/, "");

browserTest("panels inside the tablist: working tabs are not reported", async () => {
  const r = await auditHtmlBrowser(only("", INNER + INNER_PANELS));
  assert.deepEqual([order(r), reported(r)], [["#o1", "#i1", "#save", "#after"], []]);
});

browserTest("panels inside the tablist: a reachable inner tablist does not vouch for the outer one", async () => {
  assert.deepEqual(reported(await auditHtmlBrowser(only('tabindex="-1"', INNER + INNER_PANELS))), ["keyboard-unreachable #outer"]);
});

browserTest("panels inside the tablist: both levels are reported when neither can be reached", async () => {
  assert.deepEqual(reported(await auditHtmlBrowser(only('tabindex="-1"', unfocusable(INNER) + INNER_PANELS))), ["keyboard-unreachable #inner", "keyboard-unreachable #outer"]);
});

browserTest("panels inside the tablist: a mouse-only control in a panel is reported", async () => {
  const mouse = '<div id="mouse" class="p" onclick="go()">Edit</div>';
  assert.deepEqual(reported(await auditHtmlBrowser(only("", INNER + INNER_PANELS + mouse))), ["keyboard-unreachable #mouse"]);
});

browserTest("keys handled by the outer tabs do not vouch for inner tabs that handle none", async () => {
  const inner = '<div id="inner" role="tablist" aria-label="Profile"><div id="i1" role="tab" tabindex="0" aria-selected="true" onclick="go()">Name</div></div>';
  const outer = OUTER.replace('id="o1"', 'id="o1" onkeydown="move(event)"');
  assert.deepEqual(reported(await auditHtmlBrowser(nested({ outer, inner, script: "" }))), ["keyboard-inoperable #i1"]);
});

browserTest("inner tabs that send Tab back to the outer ones are a trap", async () => {
  const script = '<script>document.getElementById("i1").onkeydown = e => { if (e.key === "Tab") { e.preventDefault(); document.getElementById("o1").focus(); } };</script>';
  const r = await auditHtmlBrowser(nested({ script }));
  assert.deepEqual([r.issues.find(i => i.rule === "keyboard-trap")?.cycle, r.walkEnd], [["#o1", "#i1"], "trap"]);
});

browserTest("outer tabs that are all tab stops and switch on focus lock the keyboard out of the first panel", async () => {
  // Tab moves from the first outer tab to the second, which hides the first panel before Tab can get into it.
  const outer = OUTER.replace(' tabindex="-1"', "");
  const script = `<script>for (const n of [1, 2]) document.getElementById("o" + n).onfocus = () => { op1.hidden = n !== 1; op2.hidden = n !== 2; };</script>`;
  const r = await auditHtmlBrowser(nested({ outer, script }));
  assert.deepEqual([order(r), reported(r), r.walkEnd], [["#o1", "#o2", "#pay", "#after"], ["keyboard-unreachable #save"], "complete"]);
});

browserTest("a change that takes the inner tabs out of the tab order is a regression, and the outer tabs are not blamed", async () => {
  // Both levels have a tab of the same name, so a mix-up would show.
  const inner = INNER.replace("Name", "Profile"), panel = 'tabindex="0"';
  const d = diffKeyboard(await auditHtmlBrowser(nested({ inner, panel, script: "" })), await auditHtmlBrowser(nested({ inner: unfocusable(inner), panel, script: "" })));
  assert.deepEqual([d.lost.map(s => s.selector), d.unreachable.map(i => i.selector), d.moved], [["#i1"], ["#inner"], []]);
  assert.deepEqual(diffFailures(d), ["lost", "unreachable"]);
});

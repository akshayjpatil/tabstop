import { test } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";
import { auditHtml, computeTabOrder, selectorFor } from "../dist/engine.js";

const parse = body => new JSDOM(`<!doctype html><html lang="en"><head><title>t</title></head><body>${body}</body></html>`).window.document;
const names = body => computeTabOrder(parse(body)).map(t => t.name);
/** Ids of the tab stops, in order. */
const stops = body => { const doc = parse(body);
  return computeTabOrder(doc).map(t => doc.querySelector(t.selector).id); };

test("tab stops get real accessible names", () => {
  assert.deepEqual(names('<a href="/">Our <b>pri</b>cing<br>page</a>'), ["Our pricing page"]);
  assert.deepEqual(names('<label for="a">Email</label><input id="a">'), ["Email"]);
  assert.deepEqual(names("<label>Phone <input></label>"), ["Phone"]);
  assert.deepEqual(names('<span id="x">Close</span><span id="y" hidden>dialog</span><button aria-labelledby="x y">z</button>'), ["Close dialog"]);
  assert.deepEqual(names('<a href="/"><img alt="Acme home" src="l.png"></a>'), ["Acme home"]);
  assert.deepEqual(names('<button><svg><title>Search</title></svg></button>'), ["Search"]);
  assert.deepEqual(names('<button title="Print"></button>'), ["Print"]);
  assert.deepEqual(names('<input type="submit"><input type="button" value="Go"><input placeholder="City">'), ["Submit", "Go", "City"]);
});

test("missing names stay missing, and hidden text does not count", () => {
  assert.deepEqual(names('<a href="/"></a><button><span aria-hidden="true">x</span></button><button><i style="display:none">y</i></button>'), ["", "", ""]);
  assert.deepEqual(names('<button aria-labelledby="nope"></button>'), [""]);
});

test("field values are never used as names", async () => {
  const body = `<input type="password" value="hunter2"><input value="typed"><textarea>typed</textarea>
    <div contenteditable>typed</div><label>Repeat <input value="typed"> times</label><label>Bio<textarea>typed</textarea></label>`;
  const fromDoc = names(body);
  const { tabOrder } = await auditHtml(`<body>${body}`, "t", undefined, { axeIssues: [] });
  assert.deepEqual(tabOrder.map(t => t.name), fromDoc);
  assert.deepEqual(fromDoc, ["", "", "", "", "Repeat times", "Bio"]);
});

test("elements hidden by an ancestor are not tab stops", () => {
  assert.deepEqual(stops(`<style>.gone{display:none}.inv{visibility:hidden}</style>
    <div class="gone"><a id="a" href="/">x</a></div>
    <div class="inv"><a id="b" href="/">x</a><a id="shown" href="/" style="visibility:visible">x</a></div>
    <div hidden><button id="c">x</button></div>
    <div inert><button id="d">x</button></div>
    <dialog><button id="e">x</button></dialog>
    <noscript><a id="f" href="/">x</a></noscript>
    <video><a id="g" href="/">download</a></video>
    <details><summary id="sum">s</summary><a id="h" href="/">x</a></details>
    <details open><summary id="sum2">s</summary><a id="open" href="/">x</a></details>
    <button id="last">x</button>`), ["shown", "sum", "sum2", "open", "last"]);
});

test("disabled controls, fieldsets and their legends", () => {
  assert.deepEqual(stops(`<button id="a" disabled tabindex="0">x</button>
    <fieldset disabled><legend><input id="legend"></legend><input id="b"><legend><input id="c"></legend><a id="link" href="/">x</a></fieldset>
    <fieldset><input id="ok"></fieldset>`), ["legend", "link", "ok"]);
});

test("a radio group is one stop: the checked radio, else the first", () => {
  assert.deepEqual(stops(`<input type="radio" name="g" id="a"><input type="radio" name="g" id="b" checked><input type="radio" name="g" id="c">
    <form><input type="radio" name="g" id="d" disabled><input type="radio" name="g" id="e"><input type="radio" name="g" id="f"></form>
    <input type="radio" id="solo1"><input type="radio" id="solo2">`), ["b", "e", "solo1", "solo2"]);
});

test("contenteditable, summary, area, iframe and tabindex variants", () => {
  assert.deepEqual(stops(`<div contenteditable id="e1"><p contenteditable="true" id="nested">x</p></div>
    <div contenteditable="PLAINTEXT-ONLY" id="e2"></div><div contenteditable="false" id="no1"></div>`), ["e1", "e2"]);
  assert.deepEqual(stops(`<details open><summary id="s1">a</summary><summary id="s2">b</summary></details><summary id="s3">c</summary>`), ["s1"]);
  assert.deepEqual(stops(`<map name="m"><area id="used" href="/"><area id="nohref"></map><img usemap="#m"><map name="n"><area id="unused" href="/"></map>`), ["used"]);
  assert.deepEqual(stops(`<iframe id="f"></iframe><iframe id="g" tabindex="-1"></iframe><iframe id="h" hidden></iframe>`), ["f"]);
  assert.deepEqual(stops(`<div id="bad" tabindex="abc">x</div><div id="empty" tabindex="">x</div><a id="link" href="/" tabindex="abc">x</a>
    <a id="placeholder">x</a><input type="hidden" tabindex="0" id="hid"><div id="zero" tabindex="0">x</div><div id="two" tabindex="2">x</div><div id="one" tabindex="1">x</div>`),
  ["one", "two", "link", "zero"]);
});

test("every selector matches exactly its element", () => {
  const odd = ["a:b", "0", "-", "-1", "--x", "a b", 'q"q', "x|y", "a`b", "é", "a.b#c", "a\\b", "\n"].map(v => v.replace(/"/g, "&quot;"));
  const doc = parse(`<div id="dup"><p>1</p></div><div id="dup"><p>2</p></div><section id="dup"><p>3</p></section>
    ${odd.map(v => `<div id="${v}"><a>x</a></div><div class="${v}"><a>x</a></div><div class="${v}"><a>x</a></div>`).join("")}
    <ul><li><a>1</a><li><a>2</a></ul><ul><li><a>1</a><li><a>2</a></ul><div><div><div><div><div><i></i></div></div></div></div></div>
    <div><div><div><div><div><i></i></div></div></div></div></div><o:p>word</o:p><svg><linearGradient/><g/></svg><svg><linearGradient/></svg>
    <form><input name="id"><input name="parentElement"></form>`);
  for (const el of doc.querySelectorAll("*")) {
    const sel = selectorFor(el);
    assert.equal(doc.querySelector(sel), el, `${sel} for ${el.outerHTML.slice(0, 80)}`);
    assert.equal(doc.querySelectorAll(sel).length, 1, sel);
    assert.doesNotMatch(sel, /[|`\n]/);
  }
  assert.equal(selectorFor(doc.getElementById("a:b")), "#a\\:b");
});

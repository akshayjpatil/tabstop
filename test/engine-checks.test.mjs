import { test } from "node:test";
import assert from "node:assert";
import { auditHtml, axeToIssues } from "../dist/engine.js";
import { fixHtml } from "../dist/fix.js";

const page = (body, head = "") => `<!doctype html><html lang="en"><head><title>t</title>${head}</head><body><main><h1>T</h1>${body}</main></body></html>`;
const audit = (body, head) => auditHtml(page(body, head), "t");
const of = (r, ...rules) => r.issues.filter(i => rules.includes(i.rule));
const count = async (body, ...rules) => of(await audit(body), ...rules).length;

test("axe WCAG tags parse to a criterion, nested targets to one selector", () => {
  const violation = (tags, target) => axeToIssues({ violations: [{ id: "r", tags, help: "h", description: "d", nodes: [{ target }] }] })[0];
  assert.equal(violation(["cat.x", "wcag21aa", "wcag1411"], ["a"]).wcag, "WCAG 1.4.11");
  assert.equal(violation(["wcag2a", "wcag111"], ["a"]).wcag, "WCAG 1.1.1");
  assert.equal(violation(["best-practice"], ["a"]).wcag, "WCAG");
  assert.equal(violation([], ["#frame", ["#host", "button"]]).selector, "#frame >>> #host >>> button");
  assert.equal(violation([], ["#only"]).selector, "#only");
});

test("duplicates are dropped per element, not per rule family", async () => {
  // jsdom axe finds both; neither is reported twice.
  assert.equal(await count('<img id="a" src="a"><img id="b" src="b">', "image-alt"), 2);
  assert.equal(await count('<a href="/"></a>', "link-name", "accessible-name"), 1);
  assert.equal(await count("<button></button>", "button-name", "accessible-name"), 1);
  assert.equal(await count("<select><option>x</select>", "select-name", "form-label"), 1);
  // axe accepts a placeholder as a label; tabstop does not, even when axe flags another field.
  assert.deepEqual(of(await audit('<input id="p" placeholder="Name"><input id="q">'), "form-label", "label").map(i => i.selector).sort(), ["#p", "#q"]);
});

test("an axe crash rejects instead of returning a better score", async () => {
  const { default: axe } = await import("axe-core");
  const source = axe.source;
  try {
    axe.source = "window.axe = { run: async () => { throw new Error('boom'); } }";
    await assert.rejects(audit("<img src=x>"), /axe-core failed.*boom/);
    axe.source = "window.axe = { run: async () => ({ violations: [], incomplete: [{ id: 'label', error: { message: 'x' } }] }) }";
    assert.ok((await audit("")).notes.some(n => /crashed.*label/.test(n)));
  } finally { axe.source = source; }
  assert.ok(!(await audit("")).notes.some(n => /crashed/.test(n)));
});

test("images: hidden, decorative and titled images are not flagged", async () => {
  assert.equal(await count('<img src="x">', "image-alt"), 1);
  assert.equal(await count(`<img src="x" alt=""><img src="x" hidden><div style="display:none"><img src="x"></div><div aria-hidden="true"><img src="x"></div>
    <img src="x" role="presentation"><img src="x" role="none"><img src="x" aria-label="Chart"><img src="x" title="Chart">
    <noscript><img src="pixel"></noscript>`, "image-alt"), 0);
});

test("--fix placeholders stay unresolved until a person removes the marker", async () => {
  const before = await audit('<img src="x"><img src="y">');
  const after = await auditHtml(fixHtml(page('<img src="x"><img src="y">')).output);
  assert.equal(of(after, "image-alt").length, 2);
  assert.ok(after.score <= before.score);
  assert.equal(await count('<img src="x" alt="">', "image-alt"), 0);
});

test("form labels", async () => {
  for (const bad of ["<input>", '<input placeholder="x">', "<label><input></label>", '<input aria-labelledby="missing">', '<label for="other">x</label><input id="a">'])
    assert.equal(await count(bad, "form-label", "label"), 1, bad);
  for (const good of ["<label>x<input></label>", `<label for='a"]b'>x</label><input id='a"]b'>`, '<input title="x">', '<input aria-label="x">', '<input type="submit">',
    '<div hidden><input></div>', '<input type="hidden">'])
    assert.equal(await count(good, "form-label", "label"), 0, good);
});

test("link and button names", async () => {
  for (const good of ['<a href="/" title="Home"></a>', '<a href="/"><img src="x" alt="Home"></a>', '<a href="/"><svg><title>Home</title></svg></a>',
    '<span id="n">Home</span><a href="/" aria-labelledby="n"></a>', '<button hidden></button>'])
    assert.equal(await count(good, "accessible-name", "link-name", "button-name"), 0, good);
  assert.equal(await count('<a href="/"><img src="x" alt=""></a>', "accessible-name", "link-name"), 1);
  assert.equal(await count('<a href="/">Read more</a>', "link-purpose"), 1);
  assert.equal(await count('<a href="/" aria-label="Read more about pricing">Read more</a><button>More</button><a href="/" hidden>here</a>', "link-purpose"), 0);
});

test("names use titles and aria-labelledby inside the control, as the tab-order table does", async () => {
  const good = [['<button><i title="Settings"></i></button>', "Settings"], ['<a href="/"><abbr title="Read me"></abbr></a>', "Read me"],
    ['<button><svg aria-labelledby="cart"></svg></button><h2 id="cart">Open cart</h2>', "Open cart"], ['<a href="/"><span role="img" aria-labelledby="cart"></span></a><h2 id="cart">Cart</h2>', "Cart"],
    ['<button><svg role="img" aria-label="Gear"></svg></button>', "Gear"], ['<button><span title="ignored">Text</span></button>', "Text"]];
  for (const [html, name] of good) {
    const r = await audit(html);
    assert.equal(r.tabOrder[0].name, name, html);
    assert.equal(of(r, "accessible-name").length, 0, html);
  }
  // Two elements that label each other must not recurse for ever.
  assert.equal((await audit('<button aria-labelledby="b" id="a">A</button><button aria-labelledby="a" id="b">B</button>')).tabOrder[0].name, "B");
});

test("vague links are fine where a sentence or their own heading explains them", async () => {
  for (const good of ['<article><h2>Pricing</h2><a href="/">Read more</a></article>', '<p>We changed our pricing plans. <a href="/">Read more</a></p>', '<ul><li><h3>Shoes</h3><p><a href="/">More</a></p></li></ul>',
    '<div class="card"><h3>Shoes</h3><div><a href="/">More</a></div></div>', '<p><b>For the full guide</b> <a href="/"><em>click here</em></a></p>'])
    assert.equal(await count(good, "link-purpose"), 0, good);
  for (const bad of ['<p><a href="/">Click here</a></p>', '<div><a href="/a">click here</a> <a href="/b">Other link text here</a></div>', '<div><h1>Site</h1><a href="/">more</a></div>',
    '<div><h2>One</h2><h2>Two</h2><a href="/">more</a></div>']) {
    const found = of(await audit(bad), "link-purpose");
    assert.deepEqual(found.map(i => i.severity), ["minor"], bad);
  }
});

test("noscript content is ignored, also where its markup would end the head early", async () => {
  const r = await auditHtml('<!doctype html><html lang="en"><head><noscript><img src="p"><h4>x</h4></noscript><title>Shop</title><script>"<noscript>"</script></head><body><noscript><a href="/" tabindex="3"></a></noscript><main><h1>Shop</h1></main></body></html>');
  assert.deepEqual([r.issues.map(i => i.rule), r.tabOrder, r.structure.headings.length], [[], [], 1]);
});

test("headings and landmarks ignore hidden and overridden elements", async () => {
  assert.equal(await count("<h2>a</h2><h4>b</h4>", "heading-order"), 1);
  assert.equal(await count('<h2>a</h2><h4 hidden>b</h4><h5 role="presentation">c</h5><div role="heading" aria-level="3">d</div><h4>e</h4>', "heading-order"), 0);
  const hidden = await auditHtml('<html lang="en"><title>t</title><h1 hidden>x</h1><main hidden>x</main><article><header>x</header></article>');
  assert.equal(of(hidden, "heading-h1").length, 1);
  assert.equal(of(hidden, "landmark-main").length, 1);
  assert.deepEqual(hidden.structure, { headings: [], landmarks: [] });
});

test("positive tabindex only counts where it can take focus", async () => {
  assert.equal(await count('<a href="/" tabindex="2">Docs</a>', "positive-tabindex"), 1);
  assert.equal(await count('<a href="/" tabindex="0">Docs</a><button disabled tabindex="2">x</button><div hidden><p tabindex="3">x</p></div>', "positive-tabindex"), 0);
});

test("focus-style heuristic fires when nothing replaces the outline", async () => {
  const link = '<a class="l" href="/docs">Docs</a>';
  for (const css of ["*{outline:none}", "a:focus{outline:none}", ":focus{outline:0}", "a{outline-style:none}", "a:focus-visible{outline:0 none!important}", "@media screen{a{outline:none}}",
    "a{outline:none} a:focus{box-shadow:none}", "a{outline:none} button:focus{outline:2px solid}", "a{outline:none} a:hover{color:red}", "a{outline:none;&:focus{outline:0}}"])
    assert.equal(await count(`<style>${css}</style>${link}`, "focus-visible"), 1, css);
  assert.equal(await count('<a href="/docs" style="outline:none">Docs</a>', "focus-visible"), 1);
});

test("focus-style heuristic is silent when focus stays visible or is unknowable", async () => {
  const link = '<div class="w"><a class="l" href="/docs">Docs</a></div>';
  for (const css of ["", "a:focus:not(:focus-visible){outline:none}", ":focus{outline:none} :focus-visible{outline:2px solid}", "*{outline:none} a:focus{box-shadow:0 0 0 3px blue}",
    "a{outline:none} a:focus{background:yellow}", "a{outline:none} .w:focus-within{border:1px solid}", "a{outline:none;&:focus{outline:2px solid}}", "a:hover{outline:none}",
    "a::before{outline:none}", "input{outline:none}", ".unused{outline:none}", "@media print{a{outline:none}}", "/* a{outline:none} */", "@import 'x.css'; a{outline:none}"])
    assert.equal(await count(`<style>${css}</style>${link}`, "focus-visible"), 0, css);
  assert.equal(await count(`<link rel="stylesheet" href="x.css"><style>a{outline:none}</style>${link}`, "focus-visible"), 0);
  assert.equal(await count('<style>*{outline:none}</style><label>Name <input></label>', "focus-visible"), 0, "text caret");
});

test("notes state DOM-mode limits", async () => {
  assert.match((await audit("")).notes.join(), /colour contrast/);
  assert.ok((await audit("<iframe title=x></iframe>")).notes.some(n => /1 embedded frame/.test(n)));
  assert.ok((await audit("", "<style>body{visibility:hidden}</style>")).notes.some(n => /Do not rely/.test(n)));
  assert.ok(!(await audit("")).notes.some(n => /Do not rely|embedded frame/.test(n)));
});

test("jsdom does not write noise to the console", async t => {
  const error = t.mock.method(console, "error", () => {});
  await audit('<style>a{{{</style><p style="color:#bbb">x</p>');
  assert.equal(error.mock.callCount(), 0);
});

test("pages with thousands of elements finish in seconds", async () => {
  const links = Array.from({ length: 6000 }, (_, i) => `<a href="/${i}">${i % 2 ? "" : "Item"}</a>`).join("");
  const started = Date.now();
  const r = await audit(links);
  assert.equal(r.tabOrder.length, 6000);
  assert.equal(of(r, "link-name").length, 3000);
  assert.equal(new Set(of(r, "link-name").map(i => i.selector)).size, 3000);
  assert.ok(Date.now() - started < 30_000, `${Date.now() - started} ms`); // about 2 s; quadratic code takes minutes
});

test("a component is not blamed for what only a page can have", async () => {
  const PAGE_RULES = ["html-lang", "html-has-lang", "document-title", "heading-h1", "landmark-main"];
  for (const html of ["<button>Save</button>", "<!-- card --><div><h2>Card</h2><h3>Part</h3><a href='/x'>Prices</a></div>"]) {
    const r = await auditHtml(html);
    assert.deepEqual([r.issues, r.score], [[], 100], html);
    assert.match(r.notes.join(" "), /component/);
  }
  // Its own problems still count.
  assert.deepEqual((await auditHtml("<h2>a</h2><h4>b</h4><button></button>")).issues.map(i => i.rule).sort(), ["button-name", "heading-order"]);
  // Anything that is a page by its markup, or was fetched as one, is judged as one.
  for (const html of ["<html><body><button>Save</button></body></html>", "<!doctype html><button>Save</button>", "<body><button>Save</button></body>", "<head></head><button>Save</button>"]) {
    const r = await auditHtml(html);
    assert.equal(of(r, ...PAGE_RULES).length, 4, html);
    assert.doesNotMatch(r.notes.join(" "), /component/);
  }
  assert.equal(of(await auditHtml("<button>Save</button>", "u", "https://a.test/"), ...PAGE_RULES).length, 4);
});

test("a password in the HTML never reaches the report", async () => {
  const field = '<input type="PassWord" value="hunter2">';
  for (const html of [field, page(field), `<html><body>${field}</body></html>`, `<html><body><template>${field}</template></body></html>`, `<a href="/">${field}</a>`])
    assert.doesNotMatch(JSON.stringify(await auditHtml(html)), /hunter2/, html);
  assert.match(JSON.stringify(await auditHtml('<input value="visible">')), /visible/, "other fields are quoted as written");
});

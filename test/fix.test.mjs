import { test } from "node:test";
import assert from "node:assert";
import { readFile } from "node:fs/promises";
import { fixHtml } from "../dist/fix.js";

const fixture = n => readFile(new URL(`./fixtures/fix/${n}`, import.meta.url), "utf8");
const out = src => fixHtml(src).output;
const TODO = `data-tabstop-todo="describe this image, or keep alt='' if decorative"`;

const unchanged = src => assert.equal(out(src), src);

test("self-closing slashes stay at the end of the tag", () => {
  assert.equal(out(`<input placeholder="Search" />`), `<input placeholder="Search" aria-label="Search" />`);
  assert.equal(out(`<img src="a"/>`), `<img src="a" alt="" ${TODO}/>`);
  assert.equal(out(`<img src=a />`), `<img src=a alt="" ${TODO} />`);
  // Without a space the slash belongs to the unquoted value.
  assert.equal(out(`<img src=a/>`), `<img src=a/ alt="" ${TODO}>`);
  assert.equal(out(`<img/>`), `<img alt="" ${TODO}/>`);
});

test("removing a tabindex in front of /> does not join the slash to an unquoted value", () => {
  assert.equal(out(`<input type=checkbox tabindex="3"/>`), `<input type=checkbox />`);
  assert.equal(out(`<a href=/docs tabindex="2"/>Docs</a>`), `<a href=/docs />Docs</a>`);
});

test("a > inside an attribute value does not split the tag", () => {
  assert.equal(out(`<img onerror="a>b" src=x>`), `<img onerror="a>b" src=x alt="" ${TODO}>`);
});

test("scripts, comments, templates, textareas, data-* and exempt elements are untouched", async () => {
  const src = await fixture("untouched.html");
  const r = fixHtml(src);
  assert.equal(r.output, src);
  assert.deepEqual(r.applied, []);
  assert.deepEqual(r.todos, []);
});

test("already labelled controls are left alone", () => {
  for (const src of [
    `<label>Name <input placeholder="Jane"></label>`,
    `<label for="n">Name</label><input id="n" placeholder="Jane">`,
    `<input id=n placeholder=Jane><label for=n>Name</label>`,
    `<label><img src=u.png alt="User"> <input placeholder="Jane"></label>`,
    `<input aria-label="Name" placeholder="Jane">`,
    `<input aria-labelledby="h" placeholder="Jane">`,
    `<input title="Name" placeholder="Jane">`,
  ]) unchanged(src);
});

test("labels that do not label the control do not count", () => {
  assert.match(out(`<label><input type=checkbox> A <input placeholder="Other"></label>`), /aria-label="Other"/);
  assert.match(out(`<label><select placeholder="Pick"><option>One</option></select></label>`), /aria-label="Pick"/);
});

test("name alone is never used as a label", () => {
  const src = `<input name="q"><select name="csrf_token"></select><textarea id="c"></textarea>`;
  const r = fixHtml(src);
  assert.equal(r.output, src);
  assert.equal(r.todos.length, 3);
  assert.match(r.todos[0], /q/);
});

test("placeholder text is escaped", () => {
  assert.equal(out(`<input placeholder='Say "hi" &amp;amp; <go>'>`),
    `<input placeholder='Say "hi" &amp;amp; <go>' aria-label="Say &quot;hi&quot; &amp;amp; &lt;go&gt;">`);
});

test("lang is copied from what the page declares, never guessed", () => {
  for (const [src, want] of [
    [`<html xml:lang="fr"><body></body></html>`, `<html xml:lang="fr" lang="fr"><body></body></html>`],
    [`<HTML class=a LANG><meta property="og:locale" content="pt_BR"></html>`, `<HTML class=a lang="pt-BR"><meta property="og:locale" content="pt_BR"></html>`],
    [`<html lang=""><meta http-equiv="Content-Language" content="de"></html>`, `<html lang="de"><meta http-equiv="Content-Language" content="de"></html>`],
  ]) assert.equal(out(src), want);
  for (const src of [
    `<html><body>Bonjour</body></html>`,
    `<html lang=""><body></body></html>`,
    `<html><meta property="og:locale" content='"><script>'></html>`,
  ]) {
    const r = fixHtml(src);
    assert.equal(r.output, src);
    assert.match(r.todos[0], /lang/);
  }
  unchanged(`<html lang="fr"><body></body></html>`);
  unchanged(`<p>fragment</p>`);
  unchanged(`<header>x</header><!-- <html> -->`);
});

test("img todo names the src; author-named images are not overridden", () => {
  assert.match(fixHtml(`<img src="/hero.png">`).todos[0], /\/hero\.png/);
  unchanged(`<img src=a.png aria-label="Logo">`);
  unchanged(`<img src=a.png title="Logo">`);
});

test("table fragments are still fixed", () => {
  assert.match(out(`<tr><td><img src=a></td></tr>`), /<td><img src=a alt=""/);
});

test("positive tabindex is removed from focusable elements, zeroed on others", () => {
  assert.equal(out(`<button tabindex=3>a</button>`), `<button>a</button>`);
  assert.equal(out(`<a href="/" tabindex='2' class=x>a</a>`), `<a href="/" class=x>a</a>`);
  assert.equal(out(`<a tabindex="2">a</a>`), `<a tabindex="0">a</a>`);
  assert.equal(out(`<div TabIndex = 3>a</div>`), `<div tabindex="0">a</div>`);
  assert.equal(out(`<input type=hidden tabindex=1 value=a>`), `<input type=hidden value=a>`);
  assert.equal(out(`<button x tabindex="3"y>a</button>`), `<button x y>a</button>`);
  assert.equal(out(`<button tabindex=3 tabindex=4>a</button>`), `<button tabindex="0" tabindex=4>a</button>`);
  assert.equal(out(`<details><summary tabindex=5>s</summary></details>`), `<details><summary>s</summary></details>`);
});

test("target=_blank gets noopener, keeping existing rel tokens", () => {
  assert.equal(out(`<a href=x target=_blank>a</a>`), `<a href=x target=_blank rel="noopener">a</a>`);
  assert.equal(out(`<a target="_blank" rel="me">a</a>`), `<a target="_blank" rel="me noopener">a</a>`);
  assert.equal(out(`<a target='_BLANK' rel=me>a</a>`), `<a target='_BLANK' rel="me noopener">a</a>`);
  assert.equal(out(`<a rel='' target=_blank>a</a>`), `<a rel="noopener" target=_blank>a</a>`);
  unchanged(`<a target=_blank rel="NoReferrer">a</a>`);
  unchanged(`<a target=_blank rel="me noopener">a</a>`);
});

test("untouched bytes are preserved: BOM, CRLF, doctype, quoting, astral characters", () => {
  const src = "\uFEFF<!DOCTYPE html>\r\n<HTML>\r\n<body>\r\n  😀 <img\r\n    src='a.png'\r\n  />\r\n  <br/>\r\n</body>\r\n</html>\r\n";
  assert.equal(out(src), src.replace("'a.png'", `'a.png' alt="" ${TODO}`));
});

test("reconstructed formatting elements are only edited once", () => {
  assert.equal(out(`<p><a target=_blank><div>x</a></div>`), `<p><a target=_blank rel="noopener"><div>x</a></div>`);
});

test("fixing is idempotent", async () => {
  const sources = [
    await readFile(new URL("./fixtures/inaccessible.html", import.meta.url), "utf8"),
    await fixture("untouched.html"),
    `<html lang><img src=a/><input placeholder='"' tabindex=2 /><a target=_blank rel=me tabindex=1>x</a></html>`,
    `<b tabindex=3><p>x</b>y</p>`,
  ];
  for (const s of sources) assert.equal(out(out(s)), out(s));
});

test("JSX goes to the JSX fixer, which edits intrinsic elements only", async () => {
  const component = await fixture("component.jsx");
  assert.equal(out(component), component.replace(`tabindex="3"`, `tabindex={0}`));
  assert.match(fixHtml(component).todos.join("\n"), /line \d+: <input> name="q" needs a human-written label/);
  unchanged(`<Img src={a} />`);
  unchanged(`<Card><Image /></Card>`);
  assert.match(out(`<><img src="" /></>`), /alt=""/);
  assert.match(out(`<div style={{ color: "red" }}><img /></div>`), /<img alt=""/);
});

test("what looks like JSX but does not parse is left alone, naming the line", () => {
  for (const src of [
    `<div className="x"><input></div>`,
    `<Card><img></Card>`,
    `<><img src=a></>`,
    `import x from "./x";\n<img src=a>`,
    `export default () => <img src=a>;`,
  ]) {
    const r = fixHtml(src);
    assert.equal(r.output, src);
    assert.deepEqual(r.applied, []);
    assert.equal(r.todos.length, 1, src);
    assert.match(r.todos[0], /^line \d+: .*JSX.*rendered HTML/);
  }
});

test("HTML with scripts and template syntax is not mistaken for JSX", () => {
  for (const src of [
    `<!doctype html><script>import x from "y"; const a = <Foo b={1} />;</script><img src=a>`,
    `<p>{{ title }}</p><a href={{url}}><img src={{src}}></a><a href={% url %}>x</a><img src=a>`,
    `<pre>import x from "y"\nexport default x;</pre><img src=a>`,
    `<div title="<Foo/> className={x} <></>" data-a='={y}'>a &lt;&gt; b</div><img src=a>`,
    `<DIV><IMG SRC=a></DIV>`,
  ]) assert.match(out(src), /alt=""/i, src);
});

test("server template code inside a tag leaves the whole source alone", () => {
  for (const src of [
    `<img src="a" <% if x %>alt="y"<% end %>>`,
    `<img src="a"><input placeholder="<?= $x ?>">`,
    `<div <?php echo $attrs ?>></div><img src=a>`,
    `<img src=a {% if d %}alt=""{% endif %}>`,
    `<img src=a {% if a > b %}alt="x"{% endif %}>`,
    `<img src=a {{#if d}}alt="x"{{/if}}>`,
  ]) {
    const r = fixHtml(src);
    assert.equal(r.output, src);
    assert.deepEqual(r.applied, []);
    assert.equal(r.todos.length, 1, src);
    assert.match(r.todos[0], /template/i);
  }
});

test("template syntax in values or text does not block other fixes", () => {
  for (const src of [
    `<?xml version="1.0"?>\n<img src=a>`,
    `<p><% total %> and 5 <% 6</p><img src=a>`,
    `<a href="{% url 'x' %}" class="{% if a %}b{% endif %}">x</a><img src=a>`,
    `<a href=/u/{{ id }} data-u={% url %}>x</a><img src=a>`,
  ]) assert.match(out(src), /<img src=a alt=""/, src);
});

test("a placeholder containing template syntax is never copied", () => {
  for (const p of ["{{ label }}", "{% trans 'Name' %}", "${name}", "<? $x"]) {
    const r = fixHtml(`<input placeholder="${p}">`);
    assert.equal(r.output, `<input placeholder="${p}">`);
    assert.match(r.todos[0], /label/);
  }
});

test("an unquoted template rel is not rewritten", () => {
  unchanged(`<a target=_blank rel={{ rel }}>x</a>`);
});

test("framework bindings count as the attribute being present", () => {
  for (const src of [
    `<img src=a :alt="desc">`,
    `<img src=a [alt]="desc">`,
    `<img src=a [attr.alt]="desc">`,
    `<img src=a v-bind:alt="desc">`,
    `<img src=a x-bind:alt="desc">`,
    `<img src=a bind-alt="desc">`,
    `<img {src} {alt}>`,
    `<img v-bind="attrs">`,
    `<img ...attributes>`,
    `<img src=a :role="r">`,
    `<input :aria-label="l" placeholder="p">`,
    `<input [attr.aria-label]="l" placeholder="p">`,
    `<input [ariaLabel]="l" placeholder="p">`,
    `<input v-bind="$attrs" placeholder="p">`,
    `<input :title="t" placeholder="p">`,
    `<label :for="id">Name</label><input :id="id" placeholder="p">`,
    `<label><span v-text="t"></span><input placeholder="p"></label>`,
    `<a target=_blank :rel="r">x</a>`,
    `<a target=_blank [attr.rel]="r">x</a>`,
    `<html :lang="l"><body></body></html>`,
    `<html [attr.lang]="l"><body></body></html>`,
  ]) {
    const r = fixHtml(src);
    assert.equal(r.output, src);
    assert.deepEqual(r.todos, [], src);
  }
  assert.equal(out(`<a :href="u" tabindex="2">x</a>`), `<a :href="u">x</a>`);
});

test("a name copied from a placeholder gets a todo for a visible label", () => {
  const r = fixHtml(`<input placeholder="e.g. 10">`);
  assert.equal(r.todos.length, 1);
  assert.match(r.todos[0], /e\.g\. 10.*visible <label>/);
});

// Generous limits: each of these took many seconds (or overflowed) when quadratic.
test("large and hostile inputs finish quickly", { timeout: 60_000 }, () => {
  for (const src of [
    "<img>".repeat(40_000),
    "<img ".repeat(40_000),
    "<input placeholder=a>".repeat(10_000),
    "<label>x".repeat(5_000) + "</label>".repeat(5_000),
    "<!---->".repeat(30) + "x",
    "<!---->".repeat(20_000) + "x",
  ]) {
    const start = performance.now();
    fixHtml(src);
    assert.ok(performance.now() - start < 5000, `${src.slice(0, 20)} took ${performance.now() - start} ms`);
  }
});

test("a link that asks for rel=opener keeps its opener", () => {
  unchanged(`<a href="/x" target="_blank" rel="opener">x</a>`);
  unchanged(`<a href="/x" target="_blank" rel="nofollow OPENER">x</a>`);
  assert.equal(out(`<a href="/x" target="_blank" rel="nofollow">x</a>`), `<a href="/x" target="_blank" rel="nofollow noopener">x</a>`);
});

import { test } from "node:test";
import assert from "node:assert";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "@babel/parser";
import { fixJsx } from "../dist/fix-jsx.js";
import { fixHtml } from "../dist/fix.js";

const TODO = `data-tabstop-todo="describe this image, or keep alt='' if decorative"`;
const reparses = src => parse(src.replace(/^\uFEFF/, ""), { sourceType: "unambiguous", plugins: ["jsx", "typescript", "decorators-legacy", "decoratorAutoAccessors"] });
/** Fix, checking on the way that the result still parses and that a second run changes nothing. */
const fix = src => {
  const r = fixJsx(src);
  if (r.output !== src) reparses(r.output);
  assert.equal(fixJsx(r.output).output, r.output, "idempotent");
  return r;
};
const inForm = jsx => `const a = <form>${jsx}</form>;`;
const edits = (from, to) => assert.equal(fix(inForm(from)).output, inForm(to));
const silent = (...sources) => {
  for (const src of sources) assert.deepEqual(fix(inForm(src)), { output: inForm(src), applied: [], todos: [] }, src);
};
/** Left as written, with one TODO that matches. */
const asks = (src, pattern) => {
  const r = fix(inForm(src));
  assert.equal(r.output, inForm(src), src);
  assert.deepEqual(r.applied, [], src);
  assert.equal(r.todos.length, 1, `${src}: ${r.todos}`);
  assert.match(r.todos[0], pattern, src);
};

test("components are never touched, whatever their props", () => {
  silent(`<Image src="a" />`, `<Input placeholder="Name" tabIndex={3} />`, `<Link target="_blank" onClick={f}>x</Link>`,
    `<motion.div tabIndex={3} onClick={f} />`, `<ui.input placeholder="x" />`, `<Html></Html>`);
});

test("positive tabIndex is removed from focusable elements and zeroed on others", () => {
  for (const value of ["{3}", `"3"`, `{"3"}`, "{`3`}", "{3 as const}", "{(3)}"]) {
    edits(`<button tabIndex=${value}>a</button>`, `<button>a</button>`);
    edits(`<div tabIndex=${value}>a</div>`, `<div tabIndex={0}>a</div>`);
  }
  edits(`<a href="/" tabIndex="2">a</a>`, `<a href="/">a</a>`);
  edits(`<a href={url} tabIndex="2">a</a>`, `<a href={url}>a</a>`);
  edits(`<a tabIndex="2">a</a>`, `<a tabIndex={0}>a</a>`);
  edits(`<video controls={false} tabIndex={2} />`, `<video controls={false} tabIndex={0} />`);
  edits(`<video controls tabIndex={2} />`, `<video controls />`);
  edits(`<details><summary tabIndex={1}>a</summary><summary tabIndex={1}>b</summary></details>`,
    `<details><summary>a</summary><summary tabIndex={0}>b</summary></details>`);
  // Removing one of two would bring the other to life: only the one React uses is changed.
  edits(`<button tabIndex={3} tabIndex={4}>a</button>`, `<button tabIndex={3} tabIndex={0}>a</button>`);
  edits(`<button x tabIndex="3"y>a</button>`, `<button x y>a</button>`);
  edits(`<input type="hidden" tabIndex={1}/>`, `<input type="hidden"/>`);
  silent(`<div tabIndex={0} />`, `<div tabIndex={-1} />`, `<div tabIndex="-1" />`, `<div tabIndex={i} />`,
    `<div tabIndex={open ? 0 : -1} />`, `<div data-tabindex="3" />`);
  asks(`<div tabIndex={open ? 3 : -1} />`, /run time/);
});

test("removing an attribute never drags code into a // comment", () => {
  const src = "const a = <form>\n  <button // why\n    tabIndex={3}>a</button>\n</form>;";
  assert.equal(fix(src).output, src.replace("tabIndex={3}", ""));
});

test("a spread that may supply or override tabIndex blocks or limits the edit", () => {
  asks(`<div tabIndex={3} {...props} />`, /override/);
  // Removing it would reveal the spread's value, so it is zeroed even on a button.
  edits(`<button {...props} tabIndex={3} />`, `<button {...props} tabIndex={0} />`);
  silent(`<div {...props} />`);
});

test("rel is added or extended on links that open a new tab", () => {
  edits(`<a href="/" target="_blank">a</a>`, `<a href="/" target="_blank" rel="noopener">a</a>`);
  edits(`<area href="/" target={"_BLANK"} />`, `<area href="/" target={"_BLANK"} rel="noopener" />`);
  edits(`<a target="_blank" rel="me">a</a>`, `<a target="_blank" rel="me noopener">a</a>`);
  edits(`<a target="_blank" rel={'me'}>a</a>`, `<a target="_blank" rel={'me noopener'}>a</a>`);
  edits("<a target=\"_blank\" rel={`me`}>a</a>", "<a target=\"_blank\" rel={`me noopener`}>a</a>");
  edits(`<a rel="" target="_blank">a</a>`, `<a rel="noopener" target="_blank">a</a>`);
  edits(`<a rel target="_blank">a</a>`, `<a rel="noopener" target="_blank">a</a>`);
  silent(`<a target="_blank" rel="noopener">a</a>`, `<a target="_blank" rel="NoReferrer">a</a>`, `<a target="_blank" rel="opener">a</a>`,
    `<a target="_blank" rel={rel}>a</a>`, `<a target="_self">a</a>`, `<a target={t}>a</a>`, `<a {...p}>a</a>`,
    `<a target="_blank" rel="noopener" {...p}>a</a>`);
  asks(`<a target={ext ? "_blank" : undefined}>a</a>`, /run time/);
  asks(`<a target="_blank" {...p}>a</a>`, /spread/);
  asks(`<a {...p} target="_blank">a</a>`, /spread/);
});

test("an image without alt gets a flagged placeholder, never invented text", () => {
  const r = fix(inForm(`<img src="/hero.png" />`));
  assert.equal(r.output, inForm(`<img src="/hero.png" alt="" ${TODO} />`));
  assert.match(r.todos[0], /^line 1: Image "\/hero\.png" needs real alt/);
  edits(`<img src={src}/>`, `<img src={src} alt="" ${TODO}/>`);
  silent(`<img alt="" />`, `<img alt="A dog" />`, `<img alt={alt} />`, `<img aria-hidden />`, `<img aria-hidden="true" />`,
    `<img role="presentation" />`, `<img role={role} />`, `<div aria-hidden={true}><span><img /></span></div>`,
    `<div aria-hidden="true">{ok && <img />}</div>`);
  assert.match(fix(inForm(`<div aria-hidden="false"><img /></div>`)).output, /alt=""/);
  // An element handed to a component as a prop is not inside what surrounds the component.
  assert.match(fix(inForm(`<div aria-hidden="true"><Tip content={<img />} /></div>`)).output, /alt=""/);
  asks(`<img aria-label="Logo" />`, /move that text into alt/);
  asks(`<img title={t} />`, /move that text into alt/);
  asks(`<img {...props} />`, /spread/);
  silent(`<img alt="x" {...props} />`);
});

test("a control is named from its literal placeholder", () => {
  edits(`<input placeholder="Search" />`, `<input placeholder="Search" aria-label="Search" />`);
  edits(`<textarea placeholder={'Notes'}></textarea>`, `<textarea placeholder={'Notes'} aria-label={'Notes'}></textarea>`);
  edits(`<select placeholder={\`Pick\`} />`, `<select placeholder={\`Pick\`} aria-label={\`Pick\`} />`);
  edits(`<input placeholder='Say "hi" &amp; go' />`, `<input placeholder='Say "hi" &amp; go' aria-label='Say "hi" &amp; go' />`);
  edits(`<input aria-label="" placeholder="p" />`, `<input aria-label="p" placeholder="p" />`);
  assert.match(fix(inForm(`<input placeholder="e.g. 10" />`)).todos[0], /visible <label>/);
  for (const src of [`<input name="q" />`, `<input placeholder={t("q")} name="q" />`, `<input placeholder="\${x}" name="q" />`])
    asks(src, /name="q" needs a human-written label/);
});

test("undefined and null render nothing, so they count as not written", () => {
  assert.match(fix(inForm(`<img alt={undefined} />`)).output, /<img alt="" data-tabstop-todo="[^"]*" \/>/);
  edits(`<input aria-label={null} placeholder="p" />`, `<input aria-label="p" placeholder="p" />`);
  edits(`<a href="/x" target="_blank" rel={undefined}>x</a>`, `<a href="/x" target="_blank" rel="noopener">x</a>`);
  for (const rel of ["{true}", "{5}"]) edits(`<a href="/x" target="_blank" rel=${rel}>x</a>`, `<a href="/x" target="_blank" rel="noopener">x</a>`);
});

test("only the values a tabIndex can have are looked at, not what it depends on", () => {
  silent(`<div tabIndex={i === 1 ? 0 : -1} />`, `<div tabIndex={items.length > 1 ? 0 : -1} />`, `<div tabIndex={getIndex(1)} />`);
  for (const value of ["on ? 2 : 0", "on && 3", "n ?? 1"]) asks(`<div tabIndex={${value}} />`, /positive tabIndex at run time/);
  assert.match(fix(inForm(`<div tabIndex={+1} />`)).output, /tabIndex=\{0\}/);
});

test("components that only pass their children on do not stand in the way of a name", () => {
  for (const c of ["Suspense", "React.Fragment", "ThemeProvider", "Theme.Provider"]) edits(`<${c}><input placeholder="p" /></${c}>`, `<${c}><input placeholder="p" aria-label="p" /></${c}>`);
});

test("a long name from the file is cut in messages, which repeat it", () => {
  const long = "x".repeat(10_000);
  const r = fix(inForm(`<Label${long}>${`<input id="${long}" name="${long}" />`.repeat(3)}</Label${long}>`));
  assert.ok(r.todos.length === 3 && r.todos.every(t => t.length < 500), r.todos[0]?.slice(0, 200));
  assert.match(fix(`<html><meta property="og:locale" content="en${"-abcdefgh".repeat(20)}"/></html>`).todos[0], /needs a lang/);
});

test("labelled and unlabellable controls are left alone", () => {
  silent(
    `<label>Name <input placeholder="p" /></label>`,
    `<label>{t("name")} <input placeholder="p" /></label>`,
    `<label><span>{required && <b>*</b>}</span><input placeholder="p" /></label>`,
    `<label><img alt="User" /><input placeholder="p" /></label>`,
    `<label htmlFor="n">Name</label><input id="n" placeholder="p" />`,
    `<input id={"n"} placeholder="p" /><label htmlFor="n">Name</label>`,
    `<label htmlFor={id}>Name</label><input id={id} placeholder="p" />`,
    `<label htmlFor={\`\${id}-a\`}>Name</label><input id={\`\${id}-a\`} placeholder="p" />`,
    `<label for="n">Name</label><input id="n" placeholder="p" />`,
    `<input aria-label="Name" placeholder="p" />`, `<input aria-label={l} placeholder="p" />`,
    `<input aria-labelledby="h" placeholder="p" />`, `<input title="Name" placeholder="p" />`,
    `<input type="hidden" />`, `<input type="SUBMIT" />`, `<input type={"button"} />`);
});

test("labels that do not label the control do not count", () => {
  for (const src of [
    `<label><input type="checkbox" /> A <input placeholder="p" /></label>`,
    `<label><input placeholder="p" /></label>`,
    `<label htmlFor="other">A <input placeholder="p" /></label>`,
    `<label>{/* later */}{" "}<input placeholder="p" /></label>`,
  ]) assert.match(fix(inForm(src)).output, /aria-label="p"/, src);
});

test("a control this file cannot tell about gets a todo, not an edit", () => {
  for (const [src, why] of [
    [`<input {...register("q")} placeholder="p" />`, /spread/],
    [`<input type={type} placeholder="p" />`, /run time/],
    [`<input id={id} placeholder="p" />`, /point at its id/],
    [`<label htmlFor="other">A</label><input id="n" placeholder="p" />`, /another file/],
    [`<label htmlFor={other}>A</label><input id="n" placeholder="p" />`, /point at its id/],
    [`<label {...labelProps}>A</label><input id="n" placeholder="p" />`, /point at its id/],
    [`<Label htmlFor="n">A</Label><input id="n" placeholder="p" />`, /pointing at its id/],
    [`<label><FormattedMessage id="m" /><input placeholder="p" /></label>`, /around it/],
    [`<label htmlFor="n"><Trans /></label><input id="n" placeholder="p" />`, /pointing at its id/],
    [`<label>A {big ? <textarea /> : <input placeholder="p" />}</label>`, /around it/],
    [`<Form.Item label="Name"><input placeholder="p" /></Form.Item>`, /<Form\.Item> around it/],
    [`<FormControl><input placeholder="p" /></FormControl>`, /<FormControl> around it/],
    [`<Row title="Email"><div><input placeholder="p" /></div></Row>`, /<Row> around it/],
  ]) {
    const r = fix(inForm(src));
    assert.equal(r.output, inForm(src), src);
    assert.ok(r.todos.some(t => why.test(t) && /Nothing was changed/.test(t)), `${src}: ${r.todos}`);
  }
  // Nothing in this file says what surrounds a control a component returns bare.
  const bare = `export const Search = () => <input placeholder="Search" />;`;
  assert.equal(fix(bare).output, bare);
  assert.match(fix(bare).todos[0], /renders this component/);
});

test("lang is copied from what <html> itself declares, never guessed", () => {
  const page = (attrs, head) => `const p = <html${attrs}><head>${head}</head><body /></html>;`;
  for (const [attrs, head, lang] of [
    [` xml:lang="fr"`, "", "fr"],
    ["", `<meta property="og:locale" content="pt_BR" />`, "pt-BR"],
    ["", `<meta httpEquiv="content-language" content={"de"} />`, "de"],
  ]) assert.equal(fix(page(attrs, head)).output, page(`${attrs} lang="${lang}"`, head));
  assert.equal(fix(page(` lang="" xml:lang="fr"`, "")).output, page(` lang="fr" xml:lang="fr"`, ""));
  for (const src of [
    page("", ""),
    page("", `{fr && <meta property="og:locale" content="fr_FR" />}`),
    page("", `<meta property="og:locale" content={locale} />`),
    `const m = <meta property="og:locale" content="fr" />; const p = <html><body /></html>;`,
    page(` {...attrs}`, ""),
  ]) {
    const r = fix(src);
    assert.equal(r.output, src);
    assert.match(r.todos[0], /lang/);
  }
  for (const src of [page(` lang="en"`, ""), page(` lang={locale}`, "")]) assert.deepEqual(fix(src).todos, []);
});

test("a click handler on a static element is a suggestion, never an edit", () => {
  const r = fix("const a = (\n  <div>\n    <span onClick={go}>Go</span>\n  </div>\n);");
  assert.deepEqual(r.applied, []);
  assert.match(r.todos[0], /^line 3: <span> has onClick.*2\.1\.1.*<button type="button">/);
  asks(`<a onClick={go}>x</a>`, /2\.1\.1/);
  asks(`<div role="button" onClick={go}>x</div>`, /2\.1\.1/);
  asks(`<div {...p} onClick={go}>x</div>`, /unless its \{\.\.\.spread\}/);
  silent(`<button onClick={go}>x</button>`, `<a href="/" onClick={go}>x</a>`, `<div onClick={go} onKeyDown={key}>x</div>`,
    `<div onClick={go} onKeyUp={key}>x</div>`, `<div role="button" tabIndex={0} onClick={go}>x</div>`,
    `<div aria-hidden="true" onClick={close} />`, `<div role="presentation" onClick={stop} />`, `<Box onClick={go} />`,
    `<input type="checkbox" aria-label="a" onClick={go} />`, `<div onMouseEnter={go} />`);
});

test("untouched bytes are preserved: BOM, CRLF, comments, odd formatting, astral characters", () => {
  const src = "\uFEFF// 😀\r\nexport default () => (\r\n  <main>{/* <img> */}\r\n    <img\r\n      src='a.png'\r\n    />\r\n    {\"<img>\"}\r\n    <button   tabIndex = { 3 }\r\n    >x</button>\r\n  </main>\r\n);\r\n";
  const r = fix(src);
  assert.equal(r.output, src.replace("'a.png'", `'a.png' alt="" ${TODO}`).replace("   tabIndex = { 3 }", ""));
  assert.match(r.todos[0], /^line 4: /);
  assert.ok(r.applied.every(a => /^line \d+: /.test(a)));
});

test("TypeScript, decorators and plain JavaScript are all read", () => {
  for (const before of [
    `const f = <T,>(x: T) => x; const y = <img />;`,
    `const y = (<img />) satisfies JSX.Element as any;`,
    `function L<T>(p: Props<T>) { return <Select<T> {...p}><img /></Select>; }`,
    `class A { c(@Inject() x: string) {} accessor y = 1; render() { return <img /> } }`,
    `@observer class A extends B { @action go() {} render() { return <img /> } }`,
    `with (a) { b = <img /> }`,
  ]) assert.match(fix(before).output, /<img alt=""/, before);
  const ts = `const x = <string>y; const g = <T>(a: T): a is T => !!a;`;
  assert.deepEqual(fix(ts), { output: ts, applied: [], todos: [] });
});

test("a file that does not parse is left alone, naming the line", () => {
  const src = "const a = 1;\nconst b = <div><img></div>;\n";
  const r = fix(src);
  assert.equal(r.output, src);
  assert.deepEqual(r.applied, []);
  assert.match(r.todos[0], /^line 2: this could not be parsed as JSX\/TSX/);
  assert.equal(fixJsx("<".repeat(100)).applied.length, 0);
});

test("large files finish quickly", { timeout: 60_000 }, () => {
  for (const src of [
    inForm(`<img />`.repeat(20_000)),
    inForm(`<input placeholder="a" />`.repeat(10_000)),
    `const a = ${"x + ".repeat(5_000)}x; const b = <img />;`,
  ]) {
    const start = performance.now();
    fixJsx(src);
    assert.ok(performance.now() - start < 8000, `${src.slice(0, 30)} took ${performance.now() - start} ms`);
  }
});

test("HTML with inline script still takes the HTML path", () => {
  const src = `<!doctype html><script>const a = <div tabIndex={3} />;</script><img src=a>`;
  assert.equal(fixHtml(src).output, src.replace("<img src=a>", `<img src=a alt="" ${TODO}>`));
});

const cwd = fileURLToPath(new URL("..", import.meta.url));
const cli = (...args) => new Promise(resolve => execFile(process.execPath, ["dist/cli.js", ...args], { cwd },
  (e, out, err) => resolve({ code: e?.code ?? 0, out, err })));

test("CLI: component source is fixed by extension, and not scored", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tabstop-"));
  try {
    // No marker the content sniffing would catch: the extension decides.
    const before = "\uFEFFconst a = <div tabIndex=\"3\">x</div>;\r\n";
    for (const ext of ["tsx", "jsx", "js", "ts"]) {
      const file = join(dir, `c.${ext}`);
      await writeFile(file, before);
      const r = await cli("audit", file, "--fix");
      assert.equal(r.code, 0, r.err); assert.equal(r.out, "");
      assert.match(r.err, /✓ line 1: /); assert.match(r.err, /not audited or scored.*Storybook/);
      assert.equal(await readFile(file, "utf8"), before.replace(`"3"`, "{0}"));
    }
    const file = join(dir, "c.tsx");
    await writeFile(file, before);
    for (const flags of [[], ["--fix", "--min-score", "90"], ["--fix", "--mode", "browser"], ["--fix", "--standard", "wcag22-aa"]]) {
      const r = await cli("audit", file, ...flags);
      assert.equal(r.code, 2, flags.join(" ")); assert.match(r.err, /Storybook/);
      assert.equal(await readFile(file, "utf8"), before);
    }
    const json = await cli("audit", file, "--fix", "--json");
    assert.equal(json.code, 0); assert.equal(JSON.parse(json.out).applied.length, 1);
    assert.equal((await cli("audit", join(dir, "none.tsx"), "--fix")).code, 2);
  } finally { await rm(dir, { recursive: true }); }
});

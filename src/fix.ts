/** Deterministic, safe fixes for local HTML/JSX. No LLM required.
 *  Anything needing human judgement is flagged TODO, never invented. */
export interface FixResult { output: string; applied: string[]; todos: string[]; }

export function fixHtml(source: string): FixResult {
  let out = source; const applied: string[] = []; const todos: string[] = [];

  // 1. lang attribute
  if (/<html(?![^>]*\blang=)/i.test(out)) {
    out = out.replace(/<html/i, '<html lang="en"');
    applied.push('Added lang="en" to <html> (change if the page is not English)');
  }
  // 2. img alt placeholders (flagged, not invented)
  out = out.replace(/<img\b(?![^>]*\balt=)([^>]*)>/gi, (_m, attrs) => {
    todos.push("Image needs real alt text (placeholder alt=\"\" + TODO inserted)");
    return `<img${attrs} alt="" data-tabstop-todo="describe this image, or keep alt='' if decorative">`;
  });
  if (todos.length) applied.push(`Added alt="" placeholders to ${todos.length} image(s), flagged data-tabstop-todo`);
  // 3. label association: input with id but no label[for] and no aria-label -> wrap hint via aria-label from placeholder/name
  const labelled = new Set([...out.matchAll(/<label[^>]*\bfor=["']([^"']+)["']/gi)].map(m => m[1]));
  out = out.replace(/<(input|select|textarea)\b([^>]*)>/gi, (m, tag, attrs) => {
    const id = attrs.match(/\bid=["']([^"']+)["']/)?.[1];
    if (/aria-label|aria-labelledby/.test(attrs)) return m;
    if (id && labelled.has(id)) return m;
    const hint = attrs.match(/\bplaceholder=["']([^"']+)["']/)?.[1] || attrs.match(/\bname=["']([^"']+)["']/)?.[1];
    if (hint) { applied.push(`Added aria-label="${hint}" to <${tag}> (prefer a visible <label>)`);
      return `<${tag}${attrs} aria-label="${hint}">`; }
    todos.push(`<${tag}>${id ? ` #${id}` : ""} needs a label — no placeholder/name to derive one from`);
    return m;
  });
  // 4. positive tabindex cleanup
  const posCount = [...out.matchAll(/\btabindex=["']([1-9]\d*)["']/g)].length;
  if (posCount) { out = out.replace(/\btabindex=["'][1-9]\d*["']/g, 'tabindex="0"');
    applied.push(`Replaced ${posCount} positive tabindex value(s) with tabindex="0" — verify DOM order gives a logical tab sequence`); }
  // 5. target=_blank rel hardening (a11y-adjacent, safe)
  out = out.replace(/<a\b([^>]*\btarget=["']_blank["'][^>]*)>/gi, (m, attrs) =>
    /\brel=/.test(attrs) ? m : `<a${attrs} rel="noopener noreferrer">`);
  return { output: out, applied, todos };
}

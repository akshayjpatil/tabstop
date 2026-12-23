# tabstop report — test/fixtures/inaccessible.html

**Score: 0/100** · 19 issue(s) (4 critical, 11 serious, 4 moderate, 0 minor) · mode: browser · 2026-12-23T14:11:36.897Z

## [critical] form-label — WCAG 1.3.1 Info and Relationships / 4.1.2 Name Role Value

Form control \<input type="text"\> has no associated label.

- **Element:** `input:nth-of-type(1)`
- **HTML:** `<input type="text" placeholder="Your name">`
- **Fix:** Add a \<label for\> pointing at this control's id (placeholder text is not a label).

## [critical] button-name — WCAG 4.1.2

Buttons must have discernible text. Fix any of the following: Element does not have inner text that is visible to screen readers aria-label attribute does not exist or is empty aria-labelledby attribute does not exist, references elements that do not exist or references elements that are empty Element has no title attribute Element does not have an implicit (wrapped) \<label\> Element does not have an explicit \<label\> Element's default semantics were not overridden with role="none" or role="presentation"

- **Element:** `button`
- **HTML:** `<button></button>`
- **Fix:** See https://dequeuniversity.com/rules/axe/4.14/button-name?application=axeAPI — Ensure buttons have discernible text

## [critical] image-alt — WCAG 1.1.1

Images must have alternative text. Fix any of the following: Element does not have an alt attribute aria-label attribute does not exist or is empty aria-labelledby attribute does not exist, references elements that do not exist or references elements that are empty Element has no title attribute Element's default semantics were not overridden with role="none" or role="presentation"

- **Element:** `img`
- **HTML:** `<img src="chart.png">`
- **Fix:** See https://dequeuniversity.com/rules/axe/4.14/image-alt?application=axeAPI — Ensure \<img\> elements have alternative text or a role of none or presentation

## [critical] label — WCAG 4.1.2

Form elements must have labels. Fix any of the following: Element does not have an implicit (wrapped) \<label\> Element does not have an explicit \<label\> aria-label attribute does not exist or is empty aria-labelledby attribute does not exist, references elements that do not exist or references elements that are empty Element has no title attribute Element has no placeholder attribute Element's default semantics were not overridden with role="none" or role="presentation"

- **Element:** `input[type="email"]`
- **HTML:** `<input type="email" name="email">`
- **Fix:** See https://dequeuniversity.com/rules/axe/4.14/label?application=axeAPI — Ensure every form element has a label

## [serious] positive-tabindex — WCAG 2.4.3 Focus Order

Positive tabindex="3" hijacks the natural tab order and almost always breaks keyboard navigation.

- **Element:** `a:nth-of-type(1)`
- **HTML:** `<a href="/a" tabindex="3">click here</a>`
- **Fix:** Remove the tabindex (use tabindex="0" only if the element is not natively focusable) and fix the DOM order instead.

## [serious] positive-tabindex — WCAG 2.4.3 Focus Order

Positive tabindex="1" hijacks the natural tab order and almost always breaks keyboard navigation.

- **Element:** `a:nth-of-type(2)`
- **HTML:** `<a href="/b" tabindex="1"></a>`
- **Fix:** Remove the tabindex (use tabindex="0" only if the element is not natively focusable) and fix the DOM order instead.

## [serious] positive-tabindex — WCAG 2.4.3 Focus Order

Positive tabindex="2" hijacks the natural tab order and almost always breaks keyboard navigation.

- **Element:** `div:nth-of-type(2)`
- **HTML:** `<div onclick="go()" tabindex="2">Fake button div</div>`
- **Fix:** Remove the tabindex (use tabindex="0" only if the element is not natively focusable) and fix the DOM order instead.

## [serious] color-contrast — WCAG 1.4.3

Elements must meet minimum color contrast ratio thresholds. Fix any of the following: Element has insufficient color contrast of 1.91 (foreground color: #bbbbbb, background color: #ffffff, font size: 12.0pt (16px), font weight: normal). Expected contrast ratio of 4.5:1

- **Element:** `p`
- **HTML:** `<p class="low">Low contrast text that is hard to read.</p>`
- **Fix:** See https://dequeuniversity.com/rules/axe/4.14/color-contrast?application=axeAPI — Ensure the contrast between foreground and background colors meets WCAG 2 AA minimum contrast ratio thresholds

## [serious] document-title — WCAG 2.4.2

Documents must have \<title\> element to aid in navigation. Fix any of the following: Document does not have a non-empty \<title\> element

- **Element:** `html`
- **HTML:** `<html>`
- **Fix:** See https://dequeuniversity.com/rules/axe/4.14/document-title?application=axeAPI — Ensure each HTML document contains a non-empty \<title\> element

## [serious] html-has-lang — WCAG 3.1.1

\<html\> element must have a lang attribute. Fix any of the following: The \<html\> element does not have a lang attribute

- **Element:** `html`
- **HTML:** `<html>`
- **Fix:** See https://dequeuniversity.com/rules/axe/4.14/html-has-lang?application=axeAPI — Ensure every HTML document has a lang attribute

## [serious] link-name — WCAG 2.4.4

Links must have discernible text. Fix all of the following: Element is in tab order and does not have accessible text Fix any of the following: Element does not have text that is visible to screen readers aria-label attribute does not exist or is empty aria-labelledby attribute does not exist, references elements that do not exist or references elements that are empty Element has no title attribute

- **Element:** `a[href="/b"]`
- **HTML:** `<a href="/b" tabindex="1"></a>`
- **Fix:** See https://dequeuniversity.com/rules/axe/4.14/link-name?application=axeAPI — Ensure links have discernible text

## [serious] focus-visible — WCAG 2.4.7 Focus Visible

Tab stop 1 (a:nth-of-type(2)) looks the same with and without keyboard focus: no visible focus indicator was rendered.

- **Element:** `a:nth-of-type(2)`
- **HTML:** `<a href="/b" tabindex="1">`
- **Fix:** Add a :focus-visible style, e.g. \`outline: 2px solid; outline-offset: 2px\`, with at least 3:1 contrast against adjacent colors, and check an ancestor's overflow does not clip it.

## [serious] focus-visible — WCAG 2.4.7 Focus Visible

Tab stop 2 (div:nth-of-type(2) "Fake button div") looks the same with and without keyboard focus: no visible focus indicator was rendered.

- **Element:** `div:nth-of-type(2)`
- **HTML:** `<div onclick="go()" tabindex="2">`
- **Fix:** Add a :focus-visible style, e.g. \`outline: 2px solid; outline-offset: 2px\`, with at least 3:1 contrast against adjacent colors, and check an ancestor's overflow does not clip it.

## [serious] focus-visible — WCAG 2.4.7 Focus Visible

Tab stop 3 (a:nth-of-type(1) "click here") looks the same with and without keyboard focus: no visible focus indicator was rendered.

- **Element:** `a:nth-of-type(1)`
- **HTML:** `<a href="/a" tabindex="3">`
- **Fix:** Add a :focus-visible style, e.g. \`outline: 2px solid; outline-offset: 2px\`, with at least 3:1 contrast against adjacent colors, and check an ancestor's overflow does not clip it.

## [serious] focus-visible — WCAG 2.4.7 Focus Visible

Tab stop 6 (button) looks the same with and without keyboard focus: no visible focus indicator was rendered.

- **Element:** `button`
- **HTML:** `<button>`
- **Fix:** Add a :focus-visible style, e.g. \`outline: 2px solid; outline-offset: 2px\`, with at least 3:1 contrast against adjacent colors, and check an ancestor's overflow does not clip it.

## [moderate] heading-h1 — WCAG 1.3.1 Info and Relationships

No \<h1\> on the page.

- **Element:** `body`
- **HTML:** `<body> <div class="nav"><a href="/a" tabindex="3">click here</a> <a href="/b" tabindex="1"></a></div> <h2>Skipped h1, starts at h2</h2> <h4>Jumped to h4</h4> <p class="low">Low contrast text that is h`
- **Fix:** Add one \<h1\> naming the page's main topic.

## [moderate] heading-order — WCAG 1.3.1 Info and Relationships

Heading level skips from h2 to h4: "Jumped to h4".

- **Element:** `h4`
- **HTML:** `<h4>Jumped to h4</h4>`
- **Fix:** Use h3 here, or restructure so levels increase by one.

## [moderate] landmark-main — WCAG 1.3.1 Info and Relationships

No \<main\> landmark; screen-reader users cannot jump to the primary content.

- **Element:** `body`
- **HTML:** `<body> <div class="nav"><a href="/a" tabindex="3">click here</a> <a href="/b" tabindex="1"></a></div> <h2>Skipped h1, starts at h2</h2> <h4>Jumped to h4</h4> <p class="low">Low contrast text that is h`
- **Fix:** Wrap the primary content in \<main\>.

## [moderate] link-purpose — WCAG 2.4.4 Link Purpose (In Context)

Link text "click here" does not describe its destination on its own.

- **Element:** `a:nth-of-type(1)`
- **HTML:** `<a href="/a" tabindex="3">click here</a>`
- **Fix:** Rewrite the link text to name the destination, e.g. "Read the pricing guide".

## Keyboard tab order

| # | Element | Name | Focus visible |
|---|---|---|---|
| 1 | `a:nth-of-type(2)` | — | **NO** |
| 2 | `div:nth-of-type(2)` | Fake button div | **NO** |
| 3 | `a:nth-of-type(1)` | click here | **NO** |
| 4 | `input:nth-of-type(1)` | Your name | yes |
| 5 | `input:nth-of-type(2)` | — | yes |
| 6 | `button` | — | **NO** |

## Structure

- Headings: h2 "Skipped h1, starts at h2" → h4 "Jumped to h4"
- Landmarks: none

_Generated by [tabstop](https://github.com/akshayjpatil/tabstop) — scanners check your DOM; tabstop checks your tab order._

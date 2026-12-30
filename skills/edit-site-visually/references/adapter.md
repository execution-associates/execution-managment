# Adapter guide

## Template and controls

Keep original styling. Add these markers in the trusted editor template only. For an imported site, modify owned source or its build step. Avoid running third-party page scripts with editor privileges.

```html
<main id="preview">
  <section data-block="hero">
    <h1 data-edit="headline">Our studio</h1>
    <div data-style="intro"><p data-edit="summary">Visit soon.</p></div>
  </section>
  <section data-block="story"><p data-edit="about">Working together.</p></section>
</main>
<aside id="inspector"></aside>
```

Load `editor.css` on the admin route. Place the inspector alongside the preview on desktop and below on phones. Avoid transformed ancestors for the fixed handles. Use short stable IDs tied to content records. Text leaves must have no HTML children. Wrap just the words of a link if it contains icons. Repeated IDs share text and styles. Blocks form one contiguous group of vertical siblings. Base DOM order must match the manifest.

```js
import { mountEditor } from './editor.mjs'
const manifest = {
  text: { headline: 120, summary: 300, about: 800 },
  styles: ['hero','headline','intro','summary','story','about'],
  order: ['hero','story']
}
const editor = mountEditor({
  root: document.querySelector('#preview'),
  panel: document.querySelector('#inspector'),
  manifest, initial: page.draft,
  canEdit: session.canEditThisPage,
  onDraft: next => setUnsavedDraft(next),
  suggest: selection => requestSuggestion(page.id, selection)
})
```

The host supplies session, storage and suggestion functions. Omit `suggest` to hide AI controls. Use `editor.snapshot()` to finish typing before a save. `editor.destroy()` releases listeners and restores the original preview. Remount on page or account changes. Enter commits text, Escape cancels. Undo/redo use up to 50 local snapshots. Move buttons and dragging change section order, the width input and handle change percent width. Color, size and alignment can be adjusted independently. Keep the preview free from interactive application handlers. The adapter cannot safely disable arbitrary JavaScript.

## Storage and publication

Protect editor HTML, preview, model calls, draft reads/writes and publishing on the server with your existing session and page-specific authorization. `canEdit` is a UI guard only. If the site is static, add a protected editing service or use a private repository workflow with a reviewed branch. Do not put credentials in the browser bundle. Keep preview responses private and uncached.

On save enforce same-origin and CSRF protections, cap request size, fetch the trusted manifest for the authenticated site/page and call `validateDraft(manifest, body.draft)` from `model.mjs`. Never trust a submitted manifest or tenant ID. Persist a validated snapshot with an atomic compare-and-swap on the expected revision. Return a conflict for stale edits and offer review before retry. Keep a last-published revision. Publish only after explicit approval, with permissions checked again. Test rollback and verify the public page on the actual release path when authorized.

The draft contains `copy` keyed by text ID, `styles` keyed by style ID and `order` with each block ID once. Missing properties inherit original values. Public rendering should escape text for its destination and put sections in draft order. Map only fontSize (integer 10–144 px), width (integer 20–100 percent), color and background (six-digit hex), and align (left, center, right) to the corresponding CSS properties. Use border-box sizing and inline-block for resized inline elements. Check contrast, long text, container widths and narrow screens. Do not serve admin markup or controls publicly.

## Model integration

The callback receives `{id, prompt, text?, style}`. Resolve the selected ID and grants from the authorized page, treat page text as data, and send only the necessary public field to the configured model. Require a JSON patch such as `{"text":"Visit our studio","style":{"fontSize":42,"color":"#563596"}}`. No selectors, alternate targets, links, scripts, raw CSS or publishing instructions. Validate with `propose(manifest, draft, selectedId, patch)` on the server and return only the patch. The editor previews suggestions until applied or discarded. No model request should save, publish or change permissions.

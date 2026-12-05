// English is the source language. With Vietnamese picked, text nodes and the placeholder, title and
// aria-label attributes are swapped through the dictionary below, now and whenever the page changes.
(() => {
  const KEY = 'vx-lang';
  let lang = 'en';
  try { lang = localStorage.getItem(KEY) === 'vi' ? 'vi' : 'en'; } catch {}
  document.documentElement.lang = lang;
  for (const button of document.querySelectorAll('.lang-switch [data-lang]')) {
    button.setAttribute('aria-pressed', String(button.dataset.lang === lang));
    button.onclick = () => {
      if (button.dataset.lang === lang) return;
      try { localStorage.setItem(KEY, button.dataset.lang); } catch {}
      location.reload();
    };
  }
  if (lang !== 'vi') return;

  const DICT = /* VIONYX_I18N_DICT */[];
  const exact = new Map(), patterns = [];
  for (const entry of DICT) {
    if (entry.en != null) exact.set(entry.en, entry.vi);
    else if (entry.re) { try { patterns.push([new RegExp(entry.re), entry.vi]); } catch {} }
  }
  const letters = /[A-Za-z]/, memo = new Map();
  function translate(value) {
    const key = value.replace(/\s+/g, ' ').trim();
    if (!key || !letters.test(key)) return null;
    let out = exact.get(key);
    if (out == null && memo.has(key)) out = memo.get(key);
    else if (out == null) {
      for (const [re, vi] of patterns) {
        const match = key.match(re);
        if (match) { out = vi.replace(/\$(\d)/g, (_, n) => { const part = match[n] ?? ''; return exact.get(part) ?? part; }); break; }
      }
      if (memo.size > 5000) memo.clear();
      memo.set(key, out);
    }
    if (out == null || out === key) return null;
    const lead = value.match(/^\s*/)[0], tail = value.match(/\s*$/)[0];
    return lead + out + tail;
  }
  const ATTRS = ['placeholder', 'title', 'aria-label'];
  const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'CODE', 'PRE']);
  function text(node) {
    const parent = node.parentElement;
    if (!parent || SKIP.has(parent.tagName) || parent.closest('[translate="no"]')) return;
    const out = translate(node.nodeValue);
    if (out != null) node.nodeValue = out;
  }
  function attrs(el) {
    for (const name of ATTRS) {
      const value = el.getAttribute(name);
      if (!value) continue;
      const out = translate(value);
      if (out != null) el.setAttribute(name, out);
    }
  }
  function walk(root) {
    if (root.nodeType === 3) return text(root);
    if (root.nodeType !== 1 || SKIP.has(root.tagName)) return;
    attrs(root);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeType === 3) text(node);
      else if (!SKIP.has(node.tagName)) attrs(node);
    }
  }
  walk(document.body);
  document.title = translate(document.title) || document.title;
  new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'childList') for (const node of record.addedNodes) walk(node);
      else if (record.type === 'characterData') text(record.target);
      else if (record.type === 'attributes') {
        const value = record.target.getAttribute(record.attributeName);
        const out = value && translate(value);
        if (out != null && out !== value) record.target.setAttribute(record.attributeName, out);
      }
    }
  }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  // Dialogs built with confirm()/alert()/prompt() bypass the DOM.
  for (const name of ['confirm', 'alert', 'prompt']) {
    const native = window[name].bind(window);
    window[name] = (message, ...rest) => native(typeof message === 'string' ? (translate(message) ?? message) : message, ...rest);
  }
})();

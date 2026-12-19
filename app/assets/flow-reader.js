import '../vendor/foliate-js/view.js';
import { Overlayer } from '../vendor/foliate-js/overlayer.js';

const PALETTES = {
  paper: { bg: '#fbf8f1', fg: '#2b2723', muted: '#8a8175', link: '#a34a32', line: 'rgba(43,39,35,.14)', selection: 'rgba(163,74,50,.22)' },
  sepia: { bg: '#f3e7cf', fg: '#4a3b2a', muted: '#927e63', link: '#8b5228', line: 'rgba(74,59,42,.15)', selection: 'rgba(139,82,40,.22)' },
  green: { bg: '#e6eee1', fg: '#2c3a2e', muted: '#71806f', link: '#4d6d50', line: 'rgba(44,58,46,.14)', selection: 'rgba(77,109,80,.2)' },
  night: { bg: '#15191b', fg: '#c8c2b5', muted: '#817e75', link: '#c98867', line: 'rgba(230,225,210,.12)', selection: 'rgba(201,136,103,.28)' },
};

const FONT_STACKS = {
  serif: '"Songti SC", "Noto Serif CJK SC", "Source Han Serif SC", "STSong", "SimSun", Georgia, serif',
  sans: '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", "Segoe UI", system-ui, sans-serif',
};

export const makeReaderCSS = settings => {
  const p = PALETTES[settings.theme] || PALETTES.sepia;
  const font = FONT_STACKS[settings.font] || FONT_STACKS.serif;
  const dark = settings.theme === 'night';
  return `
    @namespace epub "http://www.idpf.org/2007/ops";
    html {
      background: ${p.bg} !important;
      color: ${p.fg} !important;
      color-scheme: ${dark ? 'dark' : 'light'};
    }
    body {
      background: ${p.bg} !important;
      color: ${p.fg} !important;
      font-family: ${font} !important;
      font-size: ${settings.fontSize}px !important;
      line-height: ${settings.lineHeight} !important;
      margin: 0 !important;
      padding: 0 !important;
      overflow-wrap: break-word;
    }
    p, li, blockquote, dd, dt, td, th {
      line-height: ${settings.lineHeight} !important;
      text-align: ${settings.justify ? 'justify' : 'start'} !important;
      -webkit-hyphens: manual;
      hyphens: manual;
      widows: 2;
      orphans: 2;
    }
    /* Respect explicit alignment attributes/styles from the book. */
    [align="left"] { text-align: left !important; }
    [align="right"] { text-align: right !important; }
    [align="center"] { text-align: center !important; }
    [align="justify"] { text-align: justify !important; }
    h1, h2, h3, h4, h5, h6 {
      color: ${p.fg} !important;
      line-height: 1.35 !important;
    }
    a:link, a:visited { color: ${p.link} !important; }
    a:hover { opacity: .82; }
    hr { border: 0; border-top: 1px solid ${p.line} !important; }
    pre { white-space: pre-wrap !important; }
    img, svg, video, canvas { max-width: 100% !important; height: auto !important; }
    table { max-width: 100% !important; }
    ::selection { background: ${p.selection}; }
    aside[epub|type~="footnote"], aside[epub|type~="endnote"] { font-size: .9em; }
  `;
};

// Books are untrusted input. Foliate's iframe needs `allow-scripts` for event
// handling in WebKit, so add a second line of defence inside each document:
// no scripts, forms, frames, or network access; only local blob images/styles.
const BOOK_CSP = "default-src 'none'; img-src blob: data:; style-src 'unsafe-inline' blob: data:; font-src blob: data:; media-src blob: data:; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none';";
const injectBookCSP = html => {
  if (typeof html !== 'string') return html;
  // XHTML documents are parsed as XML, so the meta element must self-close.
  const meta = `<meta http-equiv="Content-Security-Policy" content="${BOOK_CSP}" />`;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head([^>]*)>/i, `<head$1>${meta}`);
  return meta + html;
};

const flattenTOC = (items, depth = 0, out = []) => {
  for (const item of items || []) {
    out.push({ ...item, depth });
    if (item.subitems?.length) flattenTOC(item.subitems, depth + 1, out);
  }
  return out;
};

export class FlowReader {
  constructor(host, settings, callbacks = {}) {
    this.host = host;
    this.settings = { ...settings };
    this.callbacks = callbacks;
    this.view = null;
    this.book = null;
    this.lastDetail = null;
    this.searchToken = 0;
    this.isFixedLayout = false;
    this.destroyed = false;
    this._wheelTime = 0;
    this.onResize = () => {
      if (this.settings.flow === 'scrolled' && this.view?.renderer) {
        this.applySettings(this.settings, { initial: true });
      }
    };
  }

  async open(file, record = {}) {
    this.destroy();
    this.destroyed = false;
    globalThis.addEventListener('resize', this.onResize);
    const view = document.createElement('foliate-view');
    view.className = 'moyue-flow-view';
    this.host.append(view);
    this.view = view;
    this.host.dataset.reader = 'flow';

    // Let the loading screen paint before potentially expensive parsing.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

    await view.open(file);
    if (this.destroyed) { view.remove(); return; }
    this.book = view.book;
    this.isFixedLayout = !!view.isFixedLayout;

    view.addEventListener('relocate', event => {
      this.lastDetail = event.detail;
      this.callbacks.onSelection?.(null);
      this.callbacks.onRelocate?.(event.detail);
    });
    view.addEventListener('load', event => {
      this.callbacks.onLoad?.(event.detail);
      this.attachSelection(event.detail.doc, event.detail.index);
    });
    view.addEventListener('create-overlay', event => {
      const { index } = event.detail;
      for (const annotation of this.callbacks.getAnnotationsForIndex?.(index) || []) {
        this.addAnnotation(annotation);
      }
    });
    view.addEventListener('draw-annotation', event => {
      const { draw, annotation } = event.detail;
      draw(Overlayer.highlight, { color: annotation?.colorValue || '#e8b93f' });
    });
    view.addEventListener('show-annotation', event => {
      const { value, range } = event.detail || {};
      if (!value || value.startsWith('foliate-search:')) return;
      this.callbacks.onAnnotationClick?.({
        value,
        range,
        clientRect: range ? this.getClientRect(range) : null,
      });
    });
    view.addEventListener('external-link', event => {
      // The default view handler opens external links when the event is not
      // cancelled. Keep that behaviour, but let the shell know.
      this.callbacks.onExternalLink?.(event.detail?.href);
    });
    view.book?.transformTarget?.addEventListener('data', ({ detail }) => {
      const name = String(detail.name || '');
      if (detail.type === 'text/html' || detail.type === 'application/xhtml+xml'
        || /\.x?html?$/i.test(name)) {
        detail.data = Promise.resolve(detail.data).then(injectBookCSP);
      }
    });

    this.applySettings(this.settings, { initial: true });
    if (this.isFixedLayout) {
      view.renderer.setAttribute('zoom', 'fit-page');
    }

    const position = record.position;
    let restored = false;
    if (position?.cfi) {
      try {
        await view.init({ lastLocation: position.cfi });
        restored = true;
      } catch (err) {
        console.warn('无法恢复阅读位置，尝试按百分比恢复', err);
      }
    }
    if (!restored && Number.isFinite(position?.fraction)) {
      try {
        await view.init({ lastLocation: { fraction: position.fraction } });
        restored = true;
      } catch (err) {
        console.warn('无法按百分比恢复阅读位置', err);
      }
    }
    if (!restored) await view.init({ showTextStart: true });
    return this;
  }

  get isOpen() { return !!this.view && !!this.book; }

  applySettings(next, { initial = false } = {}) {
    if (!this.view?.renderer) return;
    const prev = this.settings;
    this.settings = { ...next };
    const { renderer } = this.view;
    if (!this.isFixedLayout) {
      const margin = Math.max(16, Number(this.settings.margin) || 56);
      const scrolled = this.settings.flow === 'scrolled';
      const hostWidth = this.host.clientWidth || 720;
      // In scrolled mode foliate uses max-inline-size directly as the body
      // width, so it has to be viewport-aware. In paginated mode its grid and
      // column divisor already handle narrow screens.
      const maxInline = scrolled
        ? Math.max(260, Math.min(720, hostWidth - 96))
        : (this.settings.columns === 2 ? 620 : 720);
      renderer.setAttribute('flow', scrolled ? 'scrolled' : 'paginated');
      renderer.setAttribute('margin', `${margin}px`);
      // `gap` is a percentage of the paginator's content box, not a length.
      renderer.setAttribute('gap', '7%');
      renderer.setAttribute('max-inline-size', `${maxInline}px`);
      renderer.setAttribute('max-column-count', String(this.settings.columns === 2 ? 2 : 1));
      renderer.setStyles?.(makeReaderCSS(this.settings));
    }
    const layoutChanged = !initial && (
      prev.flow !== this.settings.flow
      || prev.fontSize !== this.settings.fontSize
      || prev.lineHeight !== this.settings.lineHeight
      || prev.margin !== this.settings.margin
      || prev.columns !== this.settings.columns
      || prev.font !== this.settings.font
    );
    if (layoutChanged && this.lastDetail) {
      // Changing flow/font size makes the paginator reflow. Restore the exact
      // reading position once the new layout has settled.
      const savedCfi = this.lastDetail.cfi;
      const savedFraction = this.lastDetail.fraction;
      if (this._restoreTimer) clearTimeout(this._restoreTimer);
      this._restoreTimer = setTimeout(() => {
        this._restoreTimer = null;
        const target = savedCfi || { fraction: savedFraction || 0 };
        this.view?.goTo(target).catch(() => {
          if (this.view && Number.isFinite(savedFraction)) {
            this.view.goToFraction(savedFraction).catch(() => {});
          }
        });
      }, 140);
    }
  }

  async getTOC() {
    if (!this.book) return [];
    if (this.book.toc?.length) return this.book.toc;
    if (this._fallbackTOC) return this._fallbackTOC;
    const out = [];
    const sections = this.book.sections || [];
    for (let i = 0; i < sections.length && i < 120; i++) {
      try {
        const doc = await sections[i].createDocument();
        const heading = doc.querySelector('h1, h2, h3');
        const label = heading?.textContent?.trim() || `第 ${i + 1} 节`;
        out.push({ label, index: i, depth: 0 });
      } catch {
        out.push({ label: `第 ${i + 1} 节`, index: i, depth: 0 });
      }
    }
    this._fallbackTOC = flattenTOC(out);
    return this._fallbackTOC;
  }

  async goTo(target) {
    if (!this.view) return;
    await this.view.goTo(target);
  }

  async goToFraction(fraction) {
    if (!this.view) return;
    await this.view.goToFraction(Math.min(1, Math.max(0, fraction)));
  }

  async goToSearch(cfi) {
    if (!this.view) return;
    await this.view.goTo(cfi);
  }

  async next() { await this.view?.next(); }
  async prev() { await this.view?.prev(); }

  /* ------------------------------------------------------- annotations */
  attachSelection(doc, index) {
    if (!doc || doc.__moyueSelectionAttached) return;
    doc.__moyueSelectionAttached = true;
    let selectionTimer = null;
    doc.addEventListener('wheel', event => this.handleWheel(event), { passive: false });
    doc.addEventListener('mousedown', () => {
      this.callbacks.onPointerDown?.();
    });
    doc.addEventListener('mouseup', () => {
      setTimeout(() => this.reportSelection(doc, index), 30);
    });
    doc.addEventListener('keyup', event => {
      if (event.shiftKey || event.key.startsWith('Arrow')) {
        setTimeout(() => this.reportSelection(doc, index), 30);
      }
    });
    doc.addEventListener('selectionchange', () => {
      if (selectionTimer) clearTimeout(selectionTimer);
      selectionTimer = setTimeout(() => {
        const selection = doc.getSelection();
        if (!selection || selection.isCollapsed) this.callbacks.onSelection?.(null);
        else this.reportSelection(doc, index);
      }, 220);
    });
  }

  handleWheel(event) {
    if (this.destroyed) return;
    if (this.settings.wheelTurn === false) return;
    if (this.settings.flow !== 'paginated') return;
    if (event.ctrlKey || event.metaKey) return;
    if (Math.abs(event.deltaY) < 1) return;
    event.preventDefault();
    const now = performance.now();
    if (now - this._wheelTime < 360) return;
    this._wheelTime = now;
    if (event.deltaY > 0) this.next();
    else this.prev();
  }

  reportSelection(doc, index) {
    if (this.destroyed) return;
    if (this.isFixedLayout) {
      this.callbacks.onNotice?.('固定版式书籍暂不支持文字标注');
      return;
    }
    const selection = doc.getSelection?.();
    if (!selection || !selection.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (!range || range.collapsed) return;
    const text = selection.toString().replace(/\s+/g, ' ').trim();
    if (!text) return;
    let cfi;
    try { cfi = this.view.getCFI(index, range); }
    catch (err) { console.warn('无法生成选区 CFI', err); return; }
    const clientRect = this.getClientRect(range);
    if (!clientRect) return;
    this.callbacks.onSelection?.({
      kind: 'flow',
      cfi,
      text,
      index,
      range,
      clientRect,
    });
  }

  getClientRect(range) {
    if (!range) return null;
    const doc = range.startContainer?.ownerDocument || range.commonAncestorContainer?.ownerDocument;
    if (!doc) return null;
    const rects = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0);
    const rect = rects[rects.length - 1] || range.getBoundingClientRect();
    if (!rect || (!rect.width && !rect.height)) return null;
    const frame = doc.defaultView?.frameElement;
    const frameRect = frame?.getBoundingClientRect() || { left: 0, top: 0 };
    return {
      left: frameRect.left + rect.left,
      top: frameRect.top + rect.top,
      right: frameRect.left + rect.right,
      bottom: frameRect.top + rect.bottom,
      width: rect.width,
      height: rect.height,
    };
  }

  async addAnnotation(annotation) {
    if (!this.view) return null;
    try {
      const result = await this.view.addAnnotation({ ...annotation, value: annotation.cfi });
      if (result && Number.isInteger(result.index)) annotation.sectionIndex = result.index;
      return result;
    } catch (err) {
      console.warn('绘制标注失败', err);
      return null;
    }
  }

  removeAnnotation(annotation) {
    try {
      return this.view?.deleteAnnotation({ ...annotation, value: annotation.cfi });
    } catch (err) {
      console.warn('移除标注失败', err);
      return null;
    }
  }

  async refreshAnnotations() {
    if (!this.view?.renderer) return;
    for (const { index } of this.view.renderer.getContents()) {
      for (const annotation of this.callbacks.getAnnotationsForIndex?.(index) || []) {
        await this.addAnnotation(annotation);
      }
    }
  }

  getAnnotationRange(annotation, doc = null) {
    if (!this.view) return null;
    try {
      const resolved = this.view.resolveCFI(annotation.cfi);
      const targetDoc = doc || this.view.renderer.getContents()
        .find(content => content.index === resolved.index)?.doc;
      if (!targetDoc) return null;
      const anchor = typeof resolved.anchor === 'function'
        ? resolved.anchor(targetDoc) : resolved.anchor;
      if (!anchor) return null;
      return { index: resolved.index, range: anchor, doc: targetDoc };
    } catch {
      return null;
    }
  }

  getAnnotationClientRect(annotation) {
    const resolved = this.getAnnotationRange(annotation);
    if (!resolved?.range) return null;
    return this.getClientRect(resolved.range);
  }

  async search(query, onEvent, token) {
    if (!this.view || !query.trim()) return;
    this.searchToken = token;
    this.view.clearSearch?.();
    try {
      for await (const result of this.view.search({ query })) {
        if (this.destroyed || token !== this.searchToken) return;
        if (result === 'done') {
          onEvent?.({ type: 'done' });
          return;
        }
        if (typeof result.progress === 'number') {
          onEvent?.({ type: 'progress', value: result.progress });
          continue;
        }
        if (result.subitems) {
          onEvent?.({
            type: 'results',
            label: result.label || '',
            items: result.subitems.map(item => ({
              cfi: item.cfi,
              excerpt: typeof item.excerpt === 'string' ? item.excerpt
                : `${item.excerpt?.pre || ''}${item.excerpt?.match || ''}${item.excerpt?.post || ''}`,
            })),
          });
        }
      }
      onEvent?.({ type: 'done' });
    } catch (err) {
      console.error('Flow search failed', err);
      if (token === this.searchToken) onEvent?.({ type: 'error', error: err });
    }
  }

  cancelSearch() {
    this.searchToken++;
    this.view?.clearSearch?.();
  }

  destroy() {
    this.destroyed = true;
    globalThis.removeEventListener('resize', this.onResize);
    this.cancelSearch();
    if (this.view) {
      try { this.view.close(); } catch { /* ignore */ }
      this.view.remove();
    }
    this.view = null;
    this.book = null;
    this.lastDetail = null;
    this.host.innerHTML = '';
  }
}

export { PALETTES, flattenTOC };

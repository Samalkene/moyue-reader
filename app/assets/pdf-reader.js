const PDFJS_URL = new URL('../vendor/pdfjs/build/pdf.mjs', import.meta.url);
const PDF_WORKER_URL = new URL('../vendor/pdfjs/build/pdf.worker.mjs', import.meta.url);
const CMAP_URL = new URL('../vendor/pdfjs/cmaps/', import.meta.url).href;
const STANDARD_FONT_URL = new URL('../vendor/pdfjs/standard_fonts/', import.meta.url).href;

let pdfjsPromise;
const getPDFJS = () => pdfjsPromise ??= import(PDFJS_URL.href).then(pdfjs => {
  pdfjs.GlobalWorkerOptions.workerSrc = PDF_WORKER_URL.href;
  return pdfjs;
});

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const normalizeText = text => text.replace(/\s+/g, ' ').trim();

export class PdfReader {
  constructor(host, callbacks = {}) {
    this.host = host;
    this.callbacks = callbacks;
    this.doc = null;
    this.pdfjs = null;
    this.scrollEl = null;
    this.pagesEl = null;
    this.pageEls = [];
    this.pageData = [];
    this.baseWidth = 595;
    this.baseHeight = 842;
    this.scale = 1;
    this.rotation = 0;
    this.zoomMode = 'fit';
    this.currentPage = 1;
    this.numPages = 0;
    this.visible = new Set();
    this.renderQueue = new Set();
    this.rendering = 0;
    this.observer = null;
    this.destroyed = false;
    this.renderTasks = new Map();
    this.textCache = new Map();
    this.saveTimer = null;
    this.onScrollRAF = 0;
    this.searchToken = 0;
    this.renderEpoch = 0;
  }

  async open(file, record = {}) {
    this.destroy();
    this.destroyed = false;
    this.host.dataset.reader = 'pdf';
    this.pdfjs = await getPDFJS();
    if (this.destroyed) return;

    this.scrollEl = document.createElement('div');
    this.scrollEl.className = 'pdf-scroll';
    this.pagesEl = document.createElement('div');
    this.pagesEl.className = 'pdf-pages';
    this.scrollEl.append(this.pagesEl);
    this.host.append(this.scrollEl);

    this.callbacks.onStatus?.({ text: '正在读取 PDF…', hint: '按需加载，不会一次性读入整个文件' });
    const initialLength = Math.min(file.size, 1024 * 1024);
    const initialData = new Uint8Array(await file.slice(0, initialLength).arrayBuffer());
    if (this.destroyed) return;
    // The transport has to be an actual PDFDataRangeTransport instance:
    // PDF.js checks `src.range instanceof PDFDataRangeTransport`.
    // `progressiveDone: true` tells PDF.js that the initial chunk is all it
    // gets through the streaming reader; everything else is fetched on demand
    // through requestDataRange. Without it, the full reader waits forever for
    // progressive data that will never arrive.
    const transport = new this.pdfjs.PDFDataRangeTransport(file.size, initialData, true);
    transport.aborted = false;
    transport.requestDataRange = (begin, end) => {
      if (transport.aborted) return;
      file.slice(begin, end).arrayBuffer().then(buffer => {
        if (!transport.aborted) transport.onDataRange(begin, new Uint8Array(buffer));
      }).catch(err => {
        if (!transport.aborted) console.warn('PDF range read failed', begin, end, err);
      });
    };
    transport.abort = () => { transport.aborted = true; };
    this.transport = transport;

    const loadingTask = this.pdfjs.getDocument({
      range: transport,
      cMapUrl: CMAP_URL,
      cMapPacked: true,
      standardFontDataUrl: STANDARD_FONT_URL,
      isEvalSupported: false,
      disableAutoFetch: true,
      rangeChunkSize: 256 * 1024,
      useSystemFonts: true,
      onPassword: (updateCallback, reason) => {
        const ask = this.callbacks.onPassword;
        if (!ask) { updateCallback(null); return; }
        Promise.resolve(ask(reason)).then(password => updateCallback(password || null));
      },
    });
    loadingTask.onProgress = ({ loaded, total }) => {
      if (this.destroyed) return;
      const loadedMB = (loaded / 1024 / 1024).toFixed(1);
      const totalMB = total ? (total / 1024 / 1024).toFixed(1) : '?';
      this.callbacks.onStatus?.({
        text: '正在读取 PDF…',
        hint: `${loadedMB} MB / ${totalMB} MB · 按需分块读取`,
      });
    };
    this.loadingTask = loadingTask;
    this.doc = await loadingTask.promise;
    if (this.destroyed) { await this.doc.destroy(); return; }
    this.numPages = this.doc.numPages;
    this.callbacks.onStatus?.({ text: '正在排版页面…', hint: `${this.numPages} 页` });

    const first = await this.doc.getPage(1);
    const firstVp = first.getViewport({ scale: 1 });
    this.baseWidth = firstVp.width;
    this.baseHeight = firstVp.height;
    this.pageData = Array.from({ length: this.numPages }, (_, i) => ({
      width: this.baseWidth,
      height: this.baseHeight,
      naturalRotation: 0,
      rendered: false,
      rendering: false,
      index: i + 1,
    }));
    this.buildPages();
    this.attachEvents();
    this.applyZoom(this.zoomMode, { preservePage: false });

    const saved = record.position;
    const startPage = clamp(Number(saved?.page) || 1, 1, this.numPages);
    this.goToPage(startPage, { smooth: false, offset: Number(saved?.offset) || 0 });
    this.callbacks.onReady?.({ numPages: this.numPages });
    this.updateProgress();
    return this;
  }

  buildPages() {
    this.pagesEl.innerHTML = '';
    this.pageEls = [];
    for (let i = 0; i < this.numPages; i++) {
      const el = document.createElement('div');
      el.className = 'pdf-page';
      el.dataset.page = String(i + 1);
      el.setAttribute('aria-label', `第 ${i + 1} 页`);
      el.innerHTML = `<div class="pdf-page-loading">${i + 1}</div>`;
      this.pagesEl.append(el);
      this.pageEls.push(el);
    }
    this.applyPageSizes();
  }

  applyPageSizes() {
    for (let i = 0; i < this.pageEls.length; i++) {
      const data = this.pageData[i];
      const el = this.pageEls[i];
      el.style.width = `${Math.round(data.width * this.scale)}px`;
      el.style.height = `${Math.round(data.height * this.scale)}px`;
    }
  }

  attachEvents() {
    this.observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const index = Number(entry.target.dataset.page) - 1;
        if (entry.isIntersecting) {
          this.visible.add(index);
          this.enqueueRender(index);
        } else {
          this.visible.delete(index);
          this.maybeUnrender(index);
        }
      }
    }, { root: this.scrollEl, rootMargin: '900px 0px', threshold: 0.01 });
    for (const el of this.pageEls) this.observer.observe(el);

    this.scrollEl.addEventListener('scroll', () => {
      if (this.onScrollRAF) return;
      this.onScrollRAF = requestAnimationFrame(() => {
        this.onScrollRAF = 0;
        this.handleScroll();
      });
    }, { passive: true });

    this.resizeObserver = new ResizeObserver(() => {
      if (this.zoomMode === 'fit') this.applyZoom('fit', { preservePage: true });
    });
    this.resizeObserver.observe(this.scrollEl);

    this.scrollEl.addEventListener('mousedown', () => {
      this.callbacks.onPointerDown?.();
    });
    this.scrollEl.addEventListener('mouseup', () => {
      setTimeout(() => this.reportSelection(), 30);
    });
    this.scrollEl.addEventListener('keyup', event => {
      if (event.shiftKey || event.key.startsWith('Arrow')) {
        setTimeout(() => this.reportSelection(), 30);
      }
    });
    this._selectionHandler = () => {
      if (this._selectionTimer) clearTimeout(this._selectionTimer);
      this._selectionTimer = setTimeout(() => {
        const selection = window.getSelection();
        if (!selection || selection.isCollapsed) this.callbacks.onSelection?.(null);
        else this.reportSelection();
      }, 220);
    };
    document.addEventListener('selectionchange', this._selectionHandler);
  }

  reportSelection() {
    if (this.destroyed || !this.scrollEl) return;
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (!range || range.collapsed) return;
    const text = selection.toString().replace(/\s+/g, ' ').trim();
    if (!text) return;
    const startEl = (range.startContainer.nodeType === 1
      ? range.startContainer : range.startContainer.parentElement);
    const endEl = (range.endContainer.nodeType === 1
      ? range.endContainer : range.endContainer.parentElement);
    const startPage = startEl?.closest?.('.pdf-page');
    const endPage = endEl?.closest?.('.pdf-page');
    if (!startPage || !startPage.querySelector('.textLayer')) return;
    if (startPage !== endPage) {
      this.callbacks.onNotice?.('请选择同一页内的文字进行标注');
      this.callbacks.onSelection?.(null);
      return;
    }
    const pageRect = startPage.getBoundingClientRect();
    if (!pageRect.width || !pageRect.height) return;
    const rawRects = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0);
    if (!rawRects.length) return;
    const rects = rawRects.map(rect => ({
      x: (rect.left - pageRect.left) / pageRect.width,
      y: (rect.top - pageRect.top) / pageRect.height,
      w: rect.width / pageRect.width,
      h: rect.height / pageRect.height,
    }));
    const left = Math.min(...rawRects.map(rect => rect.left));
    const top = Math.min(...rawRects.map(rect => rect.top));
    const right = Math.max(...rawRects.map(rect => rect.right));
    const bottom = Math.max(...rawRects.map(rect => rect.bottom));
    this.callbacks.onSelect?.({
      kind: 'pdf',
      page: Number(startPage.dataset.page),
      text,
      rects,
      rotation: this.rotation % 360,
      clientRect: { left, top, right, bottom, width: right - left, height: bottom - top },
    });
  }

  getAnnotationClientRect(annotation) {
    const pageEl = this.pageEls[(annotation.page || 1) - 1];
    if (!pageEl) return null;
    const pageRect = pageEl.getBoundingClientRect();
    const rects = annotation.rects || [];
    if (!rects.length) return null;
    const left = Math.min(...rects.map(rect => pageRect.left + rect.x * pageRect.width));
    const top = Math.min(...rects.map(rect => pageRect.top + rect.y * pageRect.height));
    const right = Math.max(...rects.map(rect => pageRect.left + (rect.x + rect.w) * pageRect.width));
    const bottom = Math.max(...rects.map(rect => pageRect.top + (rect.y + rect.h) * pageRect.height));
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  }

  paintAnnotations(index) {
    const pageEl = this.pageEls[index];
    if (!pageEl) return;
    pageEl.querySelector('.pdf-annotation-layer')?.remove();
    const annotations = (this.callbacks.getAnnotationsForPage?.(index) || [])
      .filter(annotation => annotation.kind === 'pdf'
        && annotation.page === index + 1
        && Number(annotation.rotation || 0) === this.rotation % 360);
    if (!annotations.length) return;
    const layer = document.createElement('div');
    layer.className = 'pdf-annotation-layer';
    for (const annotation of annotations) {
      for (const rect of annotation.rects || []) {
        const el = document.createElement('div');
        el.className = 'pdf-annotation';
        el.dataset.id = annotation.id;
        el.style.left = `${rect.x * 100}%`;
        el.style.top = `${rect.y * 100}%`;
        el.style.width = `${rect.w * 100}%`;
        el.style.height = `${rect.h * 100}%`;
        el.style.background = annotation.colorValue || '#e8b93f';
        el.title = annotation.note ? annotation.note.slice(0, 200) : '点击查看标注';
        el.addEventListener('click', event => {
          event.stopPropagation();
          this.callbacks.onAnnotationClick?.(annotation, this.getAnnotationClientRect(annotation));
        });
        layer.append(el);
      }
    }
    pageEl.append(layer);
  }

  paintPageAnnotations(page) {
    this.paintAnnotations((Number(page) || 1) - 1);
  }

  handleScroll() {
    if (!this.scrollEl) return;
    const mid = this.scrollEl.scrollTop + this.scrollEl.clientHeight * 0.38;
    let current = this.currentPage;
    for (let i = 0; i < this.pageEls.length; i++) {
      const el = this.pageEls[i];
      if (el.offsetTop <= mid && el.offsetTop + el.offsetHeight > mid) { current = i + 1; break; }
      if (el.offsetTop > mid) { current = Math.max(1, i); break; }
    }
    this.currentPage = current;
    this.updateProgress();
  }

  updateProgress() {
    const el = this.pageEls[this.currentPage - 1];
    const offset = el ? clamp((this.scrollEl.scrollTop + this.scrollEl.clientHeight * 0.38 - el.offsetTop) / Math.max(1, el.offsetHeight), 0, 1) : 0;
    const percent = clamp((this.currentPage - 1 + offset) / Math.max(1, this.numPages), 0, 1);
    this.callbacks.onProgress?.({
      page: this.currentPage,
      pages: this.numPages,
      percent,
      offset,
      zoom: this.scale,
      mode: this.zoomMode,
      label: `第 ${this.currentPage} / ${this.numPages} 页`,
    });
  }

  enqueueRender(index) {
    if (this.destroyed || index < 0 || index >= this.numPages) return;
    const data = this.pageData[index];
    if (data.rendered || data.rendering) return;
    this.renderQueue.add(index);
    this.pump();
  }

  pump() {
    if (this.destroyed) return;
    while (this.rendering < 2 && this.renderQueue.size) {
      const [index] = this.renderQueue;
      this.renderQueue.delete(index);
      this.renderPage(index);
    }
  }

  async renderPage(index) {
    const data = this.pageData[index];
    const el = this.pageEls[index];
    if (!data || !el || data.rendering || data.rendered) return;
    const epoch = this.renderEpoch;
    data.rendering = true;
    this.rendering++;
    let task = null;
    try {
      const page = await this.doc.getPage(index + 1);
      if (this.destroyed || epoch !== this.renderEpoch) return;
      const dpr = Math.min(devicePixelRatio || 1, 2);
      const rotation = (page.rotate + this.rotation) % 360;
      const viewport = page.getViewport({ scale: this.scale * dpr, rotation });
      const viewportCss = page.getViewport({ scale: this.scale, rotation });
      const natural = page.getViewport({ scale: 1 });
      if (Math.abs(natural.width - data.width) > 1 || Math.abs(natural.height - data.height) > 1) {
        data.width = natural.width;
        data.height = natural.height;
        el.style.width = `${Math.round(data.width * this.scale)}px`;
        el.style.height = `${Math.round(data.height * this.scale)}px`;
      }

      // Always start from a fresh canvas. Reusing a canvas after an earlier
      // render can leave PDF.js transform state on the context; on pages that
      // are rendered more than once (notably page 1 during initial layout) that
      // composes with the new viewport and flips the bitmap.
      el.querySelector('canvas')?.remove();
      const canvas = document.createElement('canvas');
      el.prepend(canvas);
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      canvas.style.width = `${viewportCss.width}px`;
      canvas.style.height = `${viewportCss.height}px`;
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      task = page.render({ canvasContext: ctx, viewport, intent: 'display' });
      this.renderTasks.set(index, task);
      await task.promise;
      if (this.renderTasks.get(index) === task) this.renderTasks.delete(index);
      if (this.destroyed || epoch !== this.renderEpoch) return;

      let layer = el.querySelector('.textLayer');
      if (!layer) {
        layer = document.createElement('div');
        layer.className = 'textLayer';
        el.append(layer);
      }
      layer.innerHTML = '';
      layer.style.setProperty('--scale-factor', String(this.scale));
      layer.style.width = `${viewportCss.width}px`;
      layer.style.height = `${viewportCss.height}px`;
      try {
        const textLayer = new this.pdfjs.TextLayer({
          textContentSource: page.streamTextContent(),
          container: layer,
          viewport: viewportCss,
        });
        await textLayer.render();
      } catch (err) {
        console.warn('PDF text layer failed', index + 1, err);
      }
      if (this.destroyed || epoch !== this.renderEpoch) return;
      this.paintAnnotations(index);

      el.querySelector('.pdf-page-loading')?.remove();
      data.rendered = true;
    } catch (err) {
      if (!this.destroyed && epoch === this.renderEpoch) {
        console.warn('PDF page render failed', index + 1, err);
        const loading = el.querySelector('.pdf-page-loading');
        if (loading) loading.textContent = `第 ${index + 1} 页渲染失败`;
      }
    } finally {
      data.rendering = false;
      this.rendering = Math.max(0, this.rendering - 1);
      if (!this.destroyed && epoch === this.renderEpoch) this.pump();
    }
  }

  maybeUnrender(index) {
    if (this.visible.has(index)) return;
    const data = this.pageData[index];
    if (!data?.rendered) return;
    const distance = Math.abs(index + 1 - this.currentPage);
    if (distance < 7) return;
    const el = this.pageEls[index];
    const task = this.renderTasks.get(index);
    if (task) { try { task.cancel(); } catch { /* ignore */ } }
    el.querySelector('canvas')?.remove();
    el.querySelector('.textLayer')?.remove();
    el.querySelector('.pdf-annotation-layer')?.remove();
    if (!el.querySelector('.pdf-page-loading')) {
      const loading = document.createElement('div');
      loading.className = 'pdf-page-loading';
      loading.textContent = String(index + 1);
      el.append(loading);
    }
    data.rendered = false;
  }

  invalidatePages() {
    this.renderEpoch++;
    for (const task of this.renderTasks.values()) {
      try { task.cancel(); } catch { /* ignore */ }
    }
    this.renderTasks.clear();
    this.renderQueue.clear();
    this.rendering = 0;

    for (let i = 0; i < this.pageEls.length; i++) {
      const data = this.pageData[i];
      const el = this.pageEls[i];
      if (!data || !el) continue;
      data.rendered = false;
      data.rendering = false;
      el.querySelector('canvas')?.remove();
      el.querySelector('.textLayer')?.remove();
      el.querySelector('.pdf-annotation-layer')?.remove();
      if (!el.querySelector('.pdf-page-loading')) {
        const loading = document.createElement('div');
        loading.className = 'pdf-page-loading';
        loading.textContent = String(i + 1);
        el.append(loading);
      }
    }

    // Re-render the page in view promptly; the observer will pick up the rest.
    const nearby = new Set([this.currentPage - 2, this.currentPage - 1, this.currentPage, this.currentPage + 1]);
    for (const index of this.visible) nearby.add(index);
    for (const index of nearby) this.enqueueRender(index);
  }

  applyZoom(mode, { preservePage = true } = {}) {
    if (!this.scrollEl) return;
    const page = preservePage ? this.currentPage : 1;
    const ratio = preservePage ? this.pageOffsetRatio() : 0;
    if (mode === 'fit') {
      const available = Math.max(240, this.scrollEl.clientWidth - 34);
      this.scale = clamp(available / this.baseWidth, 0.2, 4);
      this.zoomMode = 'fit';
    } else if (typeof mode === 'number') {
      this.scale = clamp(mode, 0.2, 5);
      this.zoomMode = 'custom';
    }
    this.applyPageSizes();
    this.invalidatePages();
    requestAnimationFrame(() => {
      this.goToPage(page, { smooth: false, offset: ratio });
      this.updateProgress();
    });
  }

  async renderCover(maxWidth = 600, maxHeight = 900) {
    if (!this.doc) return null;
    const page = await this.doc.getPage(1);
    const rotation = ((Number(page.rotate) || 0) % 360 + 360) % 360;
    const base = page.getViewport({ scale: 1, rotation });
    const scale = Math.min(maxWidth / base.width, maxHeight / base.height);
    const viewport = page.getViewport({ scale, rotation });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport, intent: 'display' }).promise;
    return canvas.toDataURL('image/jpeg', 0.86);
  }

  pageOffsetRatio() {
    const el = this.pageEls[this.currentPage - 1];
    if (!el) return 0;
    const mid = this.scrollEl.scrollTop + this.scrollEl.clientHeight * 0.38;
    return clamp((mid - el.offsetTop) / Math.max(1, el.offsetHeight), 0, 1);
  }

  zoomIn() { this.applyZoom(this.scale * 1.15); }
  zoomOut() { this.applyZoom(this.scale / 1.15); }
  fitWidth() { this.applyZoom('fit'); }

  rotate() {
    this.rotation = (this.rotation + 90) % 360;
    const page = this.currentPage;
    this.applyPageSizes();
    this.invalidatePages();
    requestAnimationFrame(() => this.goToPage(page, { smooth: false }));
  }

  goToPage(page, { smooth = true, offset = 0 } = {}) {
    const index = clamp(Number(page) || 1, 1, this.numPages) - 1;
    const el = this.pageEls[index];
    if (!el) return;
    const top = Math.max(0, el.offsetTop + offset * el.offsetHeight - 10);
    this.scrollEl.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' });
    this.currentPage = index + 1;
    this.enqueueRender(index);
    if (index > 0) this.enqueueRender(index - 1);
    if (index + 1 < this.numPages) this.enqueueRender(index + 1);
    this.updateProgress();
  }

  nextPage() { this.goToPage(this.currentPage + 1); }
  prevPage() { this.goToPage(this.currentPage - 1); }

  async getText(index) {
    if (this.textCache.has(index)) return this.textCache.get(index);
    const page = await this.doc.getPage(index + 1);
    const content = await page.getTextContent();
    let text = '';
    for (const item of content.items) {
      text += item.str || '';
      if (item.hasEOL) text += '\n';
      else text += ' ';
    }
    const normalized = text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    this.textCache.set(index, normalized);
    return normalized;
  }

  async *search(query, token) {
    const needle = query.trim();
    if (!needle) return;
    this.searchToken = token;
    const lower = needle.toLocaleLowerCase();
    let found = 0;
    for (let i = 0; i < this.numPages; i++) {
      if (this.destroyed || token !== this.searchToken) return;
      let text = '';
      try { text = await this.getText(i); } catch { text = ''; }
      if (text) {
        const haystack = text.toLocaleLowerCase();
        let from = 0;
        while (found < 300) {
          const at = haystack.indexOf(lower, from);
          if (at < 0) break;
          const start = Math.max(0, at - 42);
          const end = Math.min(text.length, at + needle.length + 52);
          yield {
            page: i + 1,
            excerpt: text.slice(start, end).replace(/\s+/g, ' ').trim(),
            start: at,
            length: needle.length,
          };
          found++;
          from = at + Math.max(1, needle.length);
        }
      }
      yield { progress: (i + 1) / this.numPages, page: i + 1 };
      if (found >= 300) break;
    }
  }

  cancelSearch() { this.searchToken++; }

  async getOutline() {
    if (!this.doc) return [];
    try {
      const outline = await this.doc.getOutline();
      return outline || [];
    } catch {
      return [];
    }
  }

  async goToDestination(dest) {
    if (!this.doc || !dest) return false;
    try {
      const resolved = typeof dest === 'string' ? await this.doc.getDestination(dest) : dest;
      if (!Array.isArray(resolved) || !resolved.length) return false;
      const ref = resolved[0];
      let page = 1;
      if (typeof ref === 'number') page = ref + 1;
      else if (ref && typeof ref === 'object') page = (await this.doc.getPageIndex(ref)) + 1;
      this.goToPage(page, { smooth: false });
      return true;
    } catch (err) {
      console.warn('PDF destination failed', err);
      return false;
    }
  }

  getPosition() {
    const el = this.pageEls[this.currentPage - 1];
    const offset = el ? clamp((this.scrollEl.scrollTop + this.scrollEl.clientHeight * 0.38 - el.offsetTop) / Math.max(1, el.offsetHeight), 0, 1) : 0;
    return { page: this.currentPage, offset };
  }

  destroy() {
    this.destroyed = true;
    this.cancelSearch();
    this.observer?.disconnect();
    this.resizeObserver?.disconnect();
    if (this._selectionHandler) document.removeEventListener('selectionchange', this._selectionHandler);
    if (this._selectionTimer) clearTimeout(this._selectionTimer);
    if (this.onScrollRAF) cancelAnimationFrame(this.onScrollRAF);
    if (this.saveTimer) clearTimeout(this.saveTimer);
    for (const task of this.renderTasks.values()) {
      try { task.cancel(); } catch { /* ignore */ }
    }
    this.renderTasks.clear();
    if (this.loadingTask) {
      try { this.loadingTask.destroy(); } catch { /* ignore */ }
    }
    if (this.doc) {
      try { this.doc.destroy(); } catch { /* ignore */ }
    }
    this.doc = null;
    this.loadingTask = null;
    this.pageEls = [];
    this.pageData = [];
    this.textCache.clear();
    this.host.innerHTML = '';
    this.host.dataset.reader = '';
  }
}

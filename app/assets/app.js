import {
  listBooks, getBook, patchBook, deleteBook, saveHandle, loadFile,
  extractBook, loadSettings, saveSettings, defaultSettings, formatBytes, openDB, FORMAT_LABEL,
  listAnnotations, putAnnotation, deleteAnnotation,
  listReviews, getReview, putReview, deleteReview, countReviewsForBook,
  saveReviewBookSnapshot, listReviewBooks, getReviewBook, deleteReviewsForBook,
} from './store.js';
import { FlowReader, flattenTOC } from './flow-reader.js';
import { PdfReader } from './pdf-reader.js';
import { renderReviewImages, REVIEW_BACKGROUNDS } from './review-image.js';

const $ = sel => document.querySelector(sel);
const $$ = sel => [...document.querySelectorAll(sel)];

const els = {
  libraryView: $('#library-view'),
  readerView: $('#reader-view'),
  sidebar: $('#sidebar'),
  bookGrid: $('#book-grid'),
  emptyState: $('#empty-state'),
  continueCard: $('#continue-card'),
  continueCover: $('#continue-cover'),
  continueTitle: $('#continue-title'),
  continueMeta: $('#continue-meta'),
  continueProgress: $('#continue-progress'),
  continueBtn: $('#continue-btn'),
  statCount: $('#stat-count'),
  statSize: $('#stat-size'),
  formatFilters: $('#format-filters'),
  librarySearch: $('#library-search-input'),
  fileInput: $('#file-input'),
  readerStage: $('#reader-stage'),
  readerLoading: $('#reader-loading'),
  readerLoadingText: $('#reader-loading-text'),
  readerLoadingHint: $('#reader-loading-hint'),
  readerDocTitle: $('#reader-doc-title'),
  readerChapter: $('#reader-chapter'),
  readerBar: $('#reader-bar'),
  tocDrawer: $('#toc-drawer'),
  tocList: $('#toc-list'),
  notesDrawer: $('#notes-drawer'),
  annotationList: $('#annotation-list'),
  notesBtn: $('#notes-btn'),
  notesCount: $('#notes-count'),
  exportAnnotationsBtn: $('#export-annotations'),
  importAnnotationsBtn: $('#import-annotations'),
  annotationImportInput: $('#annotation-import-input'),
  selectionToolbar: $('#selection-toolbar'),
  annotationPopover: $('#annotation-popover'),
  apDot: $('#ap-dot'),
  apTitle: $('#ap-title'),
  apText: $('#ap-text'),
  apColors: $('#ap-colors'),
  apNote: $('#ap-note'),
  apTime: $('#ap-time'),
  apSave: $('#ap-save'),
  apDelete: $('#ap-delete'),
  apClose: $('#ap-close'),
  settingsDrawer: $('#settings-drawer'),
  drawerBackdrop: $('#drawer-backdrop'),
  searchPanel: $('#search-panel'),
  searchInput: $('#search-input'),
  searchStatus: $('#search-status'),
  searchResults: $('#search-results'),
  progressSlider: $('#progress-slider'),
  progressLabel: $('#progress-label'),
  progressDetail: $('#progress-detail'),
  toast: $('#toast'),
  modal: $('#modal'),
  modalTitle: $('#modal-title'),
  modalMessage: $('#modal-message'),
  modalActions: $('#modal-actions'),
  dropOverlay: $('#drop-overlay'),
  reviewsOverlay: $('#reviews-overlay'),
  reviewsHeading: $('#reviews-heading'),
  reviewsBody: $('#reviews-body'),
  reviewsNew: $('#reviews-new'),
  reviewsBack: $('#reviews-back'),
  reviewsClose: $('#reviews-close'),
  reviewBtn: $('#review-btn'),
  reviewCount: $('#review-count'),
};

const state = {
  books: [],
  filter: 'all',
  query: '',
  settings: loadSettings(),
  current: null,
  reader: null,
  mode: null,
  opening: false,
  importing: false,
  fileCache: new Map(),
  tocItems: [],
  searchToken: 0,
  searchCount: 0,
  continueBook: null,
  savedSignature: null,
  saveTimer: null,
  tocCurrent: '',
  modalResolve: null,
  fallbackPickActive: false,
  readerReady: false,
  annotations: [],
  annotationSelection: null,
  activeAnnotation: null,
  annotationSaveTimer: null,
  lastAnnotationColor: 'yellow',
  annotationImporting: false,
  reviews: [],
  reviewBooks: [],
  reviewsBookId: null,
  reviewsMode: 'list',
  reviewDraft: null,
  reviewSaveTimer: null,
  reviewPersisted: false,
  reviewImagePages: [],
  reviewImageUrls: [],
  reviewPromptBookId: null,
};

const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

const ANNOTATION_COLORS = {
  yellow: { name: '重点', value: '#e8b93f' },
  green: { name: '灵感', value: '#6fae7f' },
  blue: { name: '疑问', value: '#5b9bd5' },
  pink: { name: '喜欢', value: '#d77a8a' },
  purple: { name: '其他', value: '#9b86c9' },
};

/* --------------------------------------------------------------- toast */
let toastTimer = null;
function showToast(message, { error = false, duration = 2800 } = {}) {
  if (toastTimer) clearTimeout(toastTimer);
  els.toast.textContent = message;
  els.toast.classList.toggle('is-error', error);
  els.toast.classList.add('is-show');
  if (duration) toastTimer = setTimeout(hideToast, duration);
}
function hideToast() {
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = null;
  els.toast.classList.remove('is-show');
}

/* --------------------------------------------------------------- modal */
function closeModal(value = null) {
  els.modal.hidden = true;
  const resolve = state.modalResolve;
  state.modalResolve = null;
  resolve?.(value);
}

function showModal({ title, message = '', actions = [], content = null, html = null }) {
  if (state.modalResolve) closeModal(null);
  els.modalTitle.textContent = title;
  if (html) els.modalMessage.innerHTML = html;
  else els.modalMessage.textContent = message;
  els.modalActions.innerHTML = '';
  els.modal.hidden = false;
  return new Promise(resolve => {
    state.modalResolve = resolve;
    for (const action of actions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `btn ${action.kind === 'primary' ? 'btn-primary' : action.kind === 'danger' ? 'btn-danger' : 'btn-quiet'}`;
      btn.textContent = action.label;
      btn.addEventListener('click', () => closeModal(action.value ?? null));
      els.modalActions.append(btn);
    }
    if (content) els.modalMessage.append(content);
    els.modalActions.querySelector('button')?.focus();
  });
}

els.modal.addEventListener('click', e => {
  if (e.target === els.modal) closeModal(null);
});

function askPassword(reason) {
  const wrap = document.createElement('div');
  wrap.className = 'modal-field';
  const input = document.createElement('input');
  input.type = 'password';
  input.className = 'modal-input';
  input.placeholder = '请输入 PDF 密码';
  input.autocomplete = 'off';
  wrap.append(input);
  const intro = reason === 2 ? '密码不正确，请再试一次。' : '这份 PDF 受密码保护，请输入密码后继续。';
  const promise = showModal({
    title: '需要密码',
    message: intro,
    content: wrap,
    actions: [
      { label: '取消', value: null },
      { label: '打开', value: '__confirm__', kind: 'primary' },
    ],
  });
  setTimeout(() => input.focus(), 60);
  return promise.then(value => value === '__confirm__' ? input.value : null);
}

/* --------------------------------------------------------- annotations */
const annotationColor = key => ANNOTATION_COLORS[key] || ANNOTATION_COLORS.yellow;

const annotationTime = ts => {
  if (!ts) return '';
  const date = new Date(ts);
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  return sameDay
    ? `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
    : `${date.getMonth() + 1}月${date.getDate()}日`;
};

const annotationLabel = annotation => annotation.chapter
  || (annotation.kind === 'pdf' ? `第 ${annotation.page} 页` : `第 ${(annotation.sectionIndex || 0) + 1} 节`);

function hideSelectionToolbar({ clear = true } = {}) {
  els.selectionToolbar.hidden = true;
  if (clear) state.annotationSelection = null;
}

function positionFloating(el, clientRect, { offset = 8 } = {}) {
  if (!clientRect) return;
  const viewRect = els.readerView.getBoundingClientRect();
  const stageRect = els.readerStage.getBoundingClientRect();
  const minTop = stageRect.top - viewRect.top + 8;
  const maxBottom = stageRect.bottom - viewRect.top - 8;
  el.hidden = false;
  el.style.visibility = 'hidden';
  const width = el.offsetWidth;
  const height = el.offsetHeight;
  let left = clientRect.left - viewRect.left + clientRect.width / 2 - width / 2;
  left = clamp(left, 8, viewRect.width - width - 8);
  let top = clientRect.bottom - viewRect.top + offset;
  if (top + height > maxBottom) top = clientRect.top - viewRect.top - height - offset;
  top = clamp(top, minTop, Math.max(minTop, maxBottom - height));
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  el.style.visibility = '';
}

function updateAnnotationsBadge() {
  const count = state.annotations.length;
  els.notesCount.textContent = String(count);
  els.notesCount.hidden = count === 0;
  els.notesBtn.title = count ? `标注与笔记 (N) · ${count} 条` : '标注与笔记 (N)';
  els.exportAnnotationsBtn.disabled = count === 0;
}

function renderAnnotationColors(activeColor, onPick) {
  els.apColors.replaceChildren();
  for (const [key, color] of Object.entries(ANNOTATION_COLORS)) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `ap-color${key === activeColor ? ' is-active' : ''}`;
    btn.style.setProperty('--c', color.value);
    btn.title = color.name;
    btn.setAttribute('aria-label', color.name);
    btn.addEventListener('click', () => onPick(key));
    els.apColors.append(btn);
  }
}

async function flushAnnotationNote() {
  if (state.annotationSaveTimer) {
    clearTimeout(state.annotationSaveTimer);
    state.annotationSaveTimer = null;
  }
  const annotation = state.activeAnnotation;
  if (!annotation) return;
  const note = els.apNote.value.trim();
  if (note === (annotation.note || '')) return;
  annotation.note = note;
  annotation.updatedAt = Date.now();
  await putAnnotation(annotation);
  if (state.activeAnnotation?.id === annotation.id) {
    els.apTime.textContent = `已保存 ${annotationTime(annotation.updatedAt)}`;
  }
  if (els.notesDrawer.classList.contains('is-open')) renderAnnotationList();
}

function scheduleAnnotationNoteSave() {
  if (!state.activeAnnotation) return;
  if (state.annotationSaveTimer) clearTimeout(state.annotationSaveTimer);
  state.annotationSaveTimer = setTimeout(() => {
    state.annotationSaveTimer = null;
    flushAnnotationNote();
  }, 650);
}

function closeAnnotationPopover({ flush = true } = {}) {
  if (!state.activeAnnotation) {
    els.annotationPopover.hidden = true;
    return;
  }
  if (flush) flushAnnotationNote();
  state.activeAnnotation = null;
  els.annotationPopover.hidden = true;
}

function showAnnotationPopover(annotation, clientRect, { focusNote = false } = {}) {
  if (!annotation) return;
  if (state.activeAnnotation && state.activeAnnotation.id !== annotation.id) {
    flushAnnotationNote();
  }
  hideSelectionToolbar();
  state.activeAnnotation = annotation;
  const color = annotationColor(annotation.color);
  els.annotationPopover.style.setProperty('--ann-color', color.value);
  els.apDot.style.background = color.value;
  els.apTitle.textContent = `标注 · ${color.name}`;
  els.apText.textContent = annotation.text.length > 1200
    ? `${annotation.text.slice(0, 1200)}…` : annotation.text;
  els.apNote.value = annotation.note || '';
  els.apTime.textContent = annotation.updatedAt
    ? `${annotationTime(annotation.updatedAt)} 更新` : '';
  renderAnnotationColors(annotation.color, key => changeAnnotationColor(annotation, key));
  positionFloating(els.annotationPopover, clientRect, { offset: 10 });
  if (focusNote) {
    setTimeout(() => {
      els.apNote.focus();
      els.apNote.setSelectionRange(els.apNote.value.length, els.apNote.value.length);
    }, 60);
  }
}

function handleAnnotationSelection(selection) {
  if (!selection) return;
  if (!selection.clientRect) return;
  const existing = findOverlappingAnnotation(selection);
  if (existing) {
    hideSelectionToolbar();
    showAnnotationPopover(existing, selection.clientRect);
    return;
  }
  state.annotationSelection = selection;
  els.selectionToolbar.hidden = false;
  positionFloating(els.selectionToolbar, selection.clientRect, { offset: 10 });
}

function handleReaderPointerDown() {
  hideSelectionToolbar();
  closeAnnotationPopover();
}

function findOverlappingAnnotation(selection) {
  if (!selection) return null;
  if (selection.kind === 'pdf') {
    return state.annotations.find(annotation => {
      if (annotation.kind !== 'pdf' || annotation.page !== selection.page
        || Number(annotation.rotation || 0) !== Number(selection.rotation || 0)) return false;
      return (annotation.rects || []).some(a => (selection.rects || []).some(b =>
        a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y));
    }) || null;
  }
  if (!state.reader?.getAnnotationRange) return null;
  for (const annotation of state.annotations) {
    if (annotation.kind !== 'flow') continue;
    if (annotation.sectionIndex !== selection.index) continue;
    const resolved = state.reader.getAnnotationRange(annotation, selection.range.startContainer.ownerDocument);
    if (!resolved?.range) continue;
    try {
      const overlap = selection.range.compareBoundaryPoints(Range.END_TO_START, resolved.range) < 0
        && selection.range.compareBoundaryPoints(Range.START_TO_END, resolved.range) > 0;
      if (overlap) return annotation;
    } catch {
      // Ranges in different documents cannot be compared.
    }
  }
  return null;
}

function handleFlowAnnotationClick({ value, clientRect }) {
  const annotation = state.annotations.find(a => a.kind === 'flow' && a.cfi === value);
  if (!annotation) return;
  showAnnotationPopover(annotation, clientRect);
}

async function createAnnotationFromSelection(colorKey = state.lastAnnotationColor, { focusNote = false } = {}) {
  const selection = state.annotationSelection;
  if (!selection || !state.current) return null;
  const color = annotationColor(colorKey);
  state.lastAnnotationColor = colorKey;
  const now = Date.now();
  const annotation = {
    id: crypto.randomUUID?.() || `ann-${now}-${Math.random().toString(16).slice(2)}`,
    bookId: state.current.id,
    kind: selection.kind,
    color: colorKey,
    colorValue: color.value,
    text: selection.text,
    note: '',
    createdAt: now,
    updatedAt: now,
    chapter: selection.kind === 'flow'
      ? (state.reader?.lastDetail?.tocItem?.label || '')
      : `第 ${selection.page} 页`,
  };
  if (selection.kind === 'flow') {
    annotation.cfi = selection.cfi;
    annotation.sectionIndex = selection.index;
  } else {
    annotation.page = selection.page;
    annotation.rects = selection.rects;
    annotation.rotation = selection.rotation;
  }
  state.annotations.push(annotation);
  state.annotationSelection = null;
  els.selectionToolbar.hidden = true;
  try {
    await putAnnotation(annotation);
  } catch (err) {
    console.warn('保存标注失败', err);
    showToast('标注保存失败，请重试', { error: true });
  }
  if (annotation.kind === 'flow') {
    await state.reader?.addAnnotation?.(annotation);
  } else {
    state.reader?.paintPageAnnotations?.(annotation.page);
  }
  updateAnnotationsBadge();
  if (els.notesDrawer.classList.contains('is-open')) renderAnnotationList();
  showAnnotationPopover(annotation, selection.clientRect, { focusNote });
  return annotation;
}

async function changeAnnotationColor(annotation, colorKey) {
  const color = annotationColor(colorKey);
  if (state.activeAnnotation?.id === annotation.id) {
    annotation.note = els.apNote.value.trim();
  }
  annotation.color = colorKey;
  annotation.colorValue = color.value;
  annotation.updatedAt = Date.now();
  await putAnnotation(annotation);
  if (annotation.kind === 'flow') await state.reader?.addAnnotation?.(annotation);
  else state.reader?.paintPageAnnotations?.(annotation.page);
  if (state.activeAnnotation?.id === annotation.id) {
    els.annotationPopover.style.setProperty('--ann-color', color.value);
    els.apDot.style.background = color.value;
    els.apTitle.textContent = `标注 · ${color.name}`;
    renderAnnotationColors(colorKey, key => changeAnnotationColor(annotation, key));
  }
  if (els.notesDrawer.classList.contains('is-open')) renderAnnotationList();
}

async function deleteAnnotationRecord(annotation) {
  if (!annotation) return;
  await deleteAnnotation(annotation.id);
  state.annotations = state.annotations.filter(a => a.id !== annotation.id);
  if (annotation.kind === 'flow') state.reader?.removeAnnotation?.(annotation);
  else state.reader?.paintPageAnnotations?.(annotation.page);
  if (state.activeAnnotation?.id === annotation.id) closeAnnotationPopover({ flush: false });
  updateAnnotationsBadge();
  if (els.notesDrawer.classList.contains('is-open')) renderAnnotationList();
  showToast('已删除标注');
}

function renderAnnotationList() {
  els.annotationList.replaceChildren();
  if (!state.annotations.length) {
    const empty = document.createElement('div');
    empty.className = 'ann-empty';
    empty.innerHTML = '还没有标注。<br>选中文字后，用彩色圆点标注重点，<br>也可以写一条笔记。';
    els.annotationList.append(empty);
    return;
  }
  const sorted = [...state.annotations].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  for (const annotation of sorted) {
    const color = annotationColor(annotation.color);
    const entry = document.createElement('div');
    entry.className = 'annotation-entry';
    entry.style.setProperty('--ann-color', color.value);
    entry.dataset.id = annotation.id;
    const excerpt = document.createElement('div');
    excerpt.className = 'ae-excerpt';
    excerpt.textContent = annotation.text || '';
    const note = document.createElement('div');
    note.className = 'ae-note';
    note.textContent = annotation.note || '';
    const meta = document.createElement('div');
    meta.className = 'ae-meta';
    meta.textContent = `${annotationLabel(annotation)} · ${annotationTime(annotation.updatedAt || annotation.createdAt)}`;
    entry.append(excerpt, note, meta);

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'ae-delete';
    del.title = '删除标注';
    del.innerHTML = '<svg class="icon"><use href="#i-trash"/></svg>';
    del.addEventListener('click', event => {
      event.stopPropagation();
      deleteAnnotationRecord(annotation);
    });
    entry.append(del);
    entry.addEventListener('click', event => {
      if (event.target.closest('.ae-delete')) return;
      jumpToAnnotation(annotation);
    });
    els.annotationList.append(entry);
  }
}

async function jumpToAnnotation(annotation) {
  if (!state.reader) return;
  closeDrawers();
  if (annotation.kind === 'pdf') {
    state.reader.goToPage?.(annotation.page, { smooth: false });
    setTimeout(() => {
      state.reader.paintPageAnnotations?.(annotation.page);
      const rect = state.reader.getAnnotationClientRect?.(annotation);
      if (rect) showAnnotationPopover(annotation, rect);
    }, 380);
  } else {
    try {
      await state.reader.goTo(annotation.cfi);
      setTimeout(() => {
        const rect = state.reader.getAnnotationClientRect?.(annotation);
        if (rect) showAnnotationPopover(annotation, rect);
      }, 320);
    } catch (err) {
      console.warn('跳转标注失败', err);
      showToast('无法跳转到这条标注', { error: true });
    }
  }
}

function openNotes() {
  closeAnnotationPopover();
  hideSelectionToolbar();
  openDrawer(els.notesDrawer);
  renderAnnotationList();
}

/* ----------------------------------------------------- export / import */
const annotationKey = annotation => annotation.kind === 'flow'
  ? `flow|${annotation.cfi}`
  : `pdf|${annotation.page}|${annotation.rotation || 0}|${(annotation.rects || [])
    .map(rect => [rect.x, rect.y, rect.w, rect.h].map(value => Number(value).toFixed(4)).join(','))
    .join(';')}`;

const makeAnnotationId = () => crypto.randomUUID?.()
  || `ann-${Date.now()}-${Math.random().toString(16).slice(2)}`;

function exportAnnotationsToFile() {
  if (!state.current) return;
  if (!state.annotations.length) {
    showToast('这本书还没有标注可以导出', { error: true });
    return;
  }
  const book = state.current;
  const payload = {
    app: 'moyue-reader',
    type: 'moyue-annotations',
    version: 1,
    exportedAt: new Date().toISOString(),
    book: {
      title: book.title,
      author: book.author || '',
      format: book.format,
      size: book.size,
      lastModified: book.lastModified,
    },
    annotations: state.annotations.map(annotation => {
      const { bookId, ...rest } = annotation;
      return rest;
    }),
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const safeTitle = (book.title || '书籍').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
  const date = new Date();
  const stamp = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}-${String(date.getHours()).padStart(2, '0')}${String(date.getMinutes()).padStart(2, '0')}`;
  link.href = url;
  link.download = `${safeTitle}-标注-${stamp}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  showToast(`已导出 ${state.annotations.length} 条标注`);
}

function normalizeImportedAnnotation(raw, bookId) {
  if (!raw || typeof raw !== 'object') return null;
  const kind = raw.kind === 'pdf' ? 'pdf' : raw.kind === 'flow' ? 'flow' : null;
  if (!kind) return null;
  const text = String(raw.text || '').slice(0, 200000).trim();
  if (!text) return null;
  const colorKey = ANNOTATION_COLORS[raw.color] ? raw.color : 'yellow';
  const color = annotationColor(colorKey);
  const now = Date.now();
  const createdAt = Number(raw.createdAt);
  const updatedAt = Number(raw.updatedAt);
  const annotation = {
    id: makeAnnotationId(),
    bookId,
    kind,
    color: colorKey,
    colorValue: color.value,
    text,
    note: String(raw.note || '').slice(0, 100000),
    createdAt: Number.isFinite(createdAt) && createdAt > 0 ? createdAt : now,
    updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : now,
    chapter: String(raw.chapter || ''),
  };
  if (kind === 'flow') {
    const cfi = String(raw.cfi || '');
    if (!cfi.startsWith('epubcfi(')) return null;
    annotation.cfi = cfi;
    return annotation;
  }
  const page = Number(raw.page);
  if (!Number.isInteger(page) || page < 1) return null;
  const rects = (Array.isArray(raw.rects) ? raw.rects : [])
    .map(rect => ({
      x: Number(rect?.x), y: Number(rect?.y),
      w: Number(rect?.w), h: Number(rect?.h),
    }))
    .filter(rect => [rect.x, rect.y, rect.w, rect.h].every(Number.isFinite)
      && rect.x >= 0 && rect.y >= 0 && rect.w > 0 && rect.h > 0)
    .slice(0, 200);
  if (!rects.length) return null;
  annotation.page = page;
  annotation.rects = rects;
  annotation.rotation = Number(raw.rotation) || 0;
  return annotation;
}

async function importAnnotationsFile(file) {
  if (!file || !state.current || !state.reader) return;
  if (state.annotationImporting) return;
  state.annotationImporting = true;
  try {
    if (file.size > 20 * 1024 * 1024) throw new Error('文件超过 20 MB');
    const text = await file.text();
    let payload;
    try { payload = JSON.parse(text); }
    catch { throw new Error('不是有效的 JSON 文件'); }
    const list = Array.isArray(payload) ? payload : payload?.annotations;
    if (!Array.isArray(list) || !list.length) throw new Error('文件里没有标注');
    const sourceTitle = payload?.book?.title;
    const sourceFormat = payload?.book?.format;
    const titleWarning = sourceTitle && sourceTitle !== state.current.title
      ? `\n\n注意：文件来自《${sourceTitle}》，当前书是《${state.current.title}》。不同书籍的位置可能无法准确对应。`
      : '';
    const formatWarning = sourceFormat && sourceFormat !== state.current.format
      ? `\n来源格式是 ${String(sourceFormat).toUpperCase()}，当前书是 ${String(state.current.format).toUpperCase()}。`
      : '';
    const normalized = [];
    let invalid = 0;
    for (const raw of list) {
      const annotation = normalizeImportedAnnotation(raw, state.current.id);
      if (!annotation || annotation.kind !== state.mode) { invalid++; continue; }
      if (annotation.kind === 'flow') {
        try {
          annotation.sectionIndex = state.reader.view.resolveCFI(annotation.cfi).index;
        } catch {
          invalid++;
          continue;
        }
      } else if (annotation.page > state.reader.numPages) {
        invalid++;
        continue;
      }
      normalized.push(annotation);
    }
    if (!normalized.length) throw new Error('没有可导入的有效标注');

    const choice = await showModal({
      title: '导入标注',
      message: `来自《${sourceTitle || '未知书籍'}》的 ${normalized.length} 条标注。\n\n将导入到当前书《${state.current.title}》。${titleWarning}${formatWarning}\n\n「合并」保留现有标注，同一位置以较新的版本为准；\n「替换」会先删除当前书的全部标注。`,
      actions: [
        { label: '取消', value: null },
        { label: '替换当前标注', value: 'replace', kind: 'danger' },
        { label: '合并导入', value: 'merge', kind: 'primary' },
      ],
    });
    if (!choice) return;

    closeAnnotationPopover({ flush: false });
    const affectedPdfPages = new Set();
    if (choice === 'replace') {
      const old = [...state.annotations];
      for (const annotation of old) {
        if (annotation.kind === 'flow') state.reader.removeAnnotation?.(annotation);
        else affectedPdfPages.add(annotation.page);
        await deleteAnnotation(annotation.id);
      }
      state.annotations = [];
    }

    const existingByKey = new Map(state.annotations.map(annotation => [annotationKey(annotation), annotation]));
    let added = 0;
    let updated = 0;
    let skipped = 0;
    for (const annotation of normalized) {
      const key = annotationKey(annotation);
      const existing = existingByKey.get(key);
      if (existing) {
        const newer = (annotation.updatedAt || 0) > (existing.updatedAt || 0);
        const fillsEmptyNote = !existing.note && annotation.note;
        if (!newer && !fillsEmptyNote) { skipped++; continue; }
        existing.note = annotation.note || existing.note;
        existing.color = annotation.color;
        existing.colorValue = annotation.colorValue;
        existing.updatedAt = Math.max(existing.updatedAt || 0, annotation.updatedAt || 0);
        await putAnnotation(existing);
        if (existing.kind === 'flow') await state.reader.addAnnotation?.(existing);
        else affectedPdfPages.add(existing.page);
        updated++;
        continue;
      }
      state.annotations.push(annotation);
      existingByKey.set(key, annotation);
      await putAnnotation(annotation);
      if (annotation.kind === 'flow') await state.reader.addAnnotation?.(annotation);
      else affectedPdfPages.add(annotation.page);
      added++;
    }

    for (const page of affectedPdfPages) state.reader.paintPageAnnotations?.(page);
    updateAnnotationsBadge();
    if (els.notesDrawer.classList.contains('is-open')) renderAnnotationList();
    const parts = [`新增 ${added} 条`];
    if (updated) parts.push(`更新 ${updated} 条`);
    if (skipped) parts.push(`跳过 ${skipped} 条重复`);
    if (invalid) parts.push(`${invalid} 条无效`);
    showToast(`导入完成：${parts.join('，')}`);
  } catch (err) {
    console.error('导入标注失败', err);
    showToast(`导入失败：${err.message || '文件格式不正确'}`, { error: true, duration: 5000 });
  } finally {
    state.annotationImporting = false;
    els.annotationImportInput.value = '';
  }
}

/* ------------------------------------------------------------ settings */
const themeNames = { paper: '纸张', sepia: '羊皮纸', green: '护眼', night: '夜间' };

function applySettingsUI() {
  const s = state.settings;
  els.readerView.dataset.theme = s.theme;
  for (const btn of $$('.theme-swatch')) btn.classList.toggle('is-active', btn.dataset.theme === s.theme);
  for (const btn of $$('#flow-seg button')) btn.classList.toggle('is-active', btn.dataset.flow === s.flow);
  for (const btn of $$('#font-seg button')) btn.classList.toggle('is-active', btn.dataset.font === s.font);
  for (const btn of $$('#column-seg button')) btn.classList.toggle('is-active', Number(btn.dataset.columns) === Number(s.columns));
  $('#font-size').value = s.fontSize;
  $('#font-size-val').textContent = `${s.fontSize} px`;
  $('#line-height').value = s.lineHeight;
  $('#line-height-val').textContent = Number(s.lineHeight).toFixed(2);
  $('#page-margin').value = s.margin;
  $('#page-margin-val').textContent = `${s.margin} px`;
  $('#justify-toggle').checked = !!s.justify;
  $('#wheel-turn-toggle').checked = s.wheelTurn !== false;
  for (const el of $$('.theme-swatch')) el.title = themeNames[el.dataset.theme] || '';
}

function updateSettings(patch) {
  state.settings = { ...state.settings, ...patch };
  saveSettings(state.settings);
  applySettingsUI();
  if (state.mode === 'flow') state.reader?.applySettings?.(state.settings);
}

function setFixedLayoutUI(fixed) {
  els.readerView.classList.toggle('is-fixed', !!fixed);
}

/* ------------------------------------------------------------- library */
function bookCoverMarkup(book) {
  const wrap = document.createElement('div');
  wrap.className = 'book-cover-wrap';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'book-cover';
  btn.setAttribute('aria-label', `打开《${book.title}》`);
  if (book.cover) {
    const img = document.createElement('img');
    img.src = book.cover;
    img.alt = '';
    img.loading = 'lazy';
    btn.append(img);
  } else {
    const fallback = document.createElement('div');
    fallback.className = 'cover-fallback';
    fallback.dataset.format = book.format;
    const top = document.createElement('span');
    top.className = 'cf-top';
    top.textContent = 'MOYUE LIBRARY';
    const title = document.createElement('span');
    title.className = 'cf-title';
    title.textContent = book.title;
    const bottom = document.createElement('span');
    bottom.className = 'cf-bottom';
    const author = document.createElement('span');
    author.textContent = book.author || '未知作者';
    const fmt = document.createElement('span');
    fmt.className = 'cf-format';
    fmt.textContent = book.formatLabel || book.format.toUpperCase();
    bottom.append(author, fmt);
    fallback.append(top, title, bottom);
    btn.append(fallback);
  }
  const badge = document.createElement('span');
  badge.className = 'format-badge';
  badge.textContent = book.formatLabel || book.format.toUpperCase();
  wrap.append(btn, badge);
  return wrap;
}

function renderLibrary() {
  const total = state.books.length;
  els.statCount.textContent = String(total);
  els.statSize.textContent = formatBytes(state.books.reduce((sum, b) => sum + (b.size || 0), 0));

  if (!total) {
    els.emptyState.hidden = false;
    els.bookGrid.hidden = true;
    els.continueCard.hidden = true;
    els.bookGrid.innerHTML = '';
    return;
  }
  els.emptyState.hidden = true;
  els.bookGrid.hidden = false;

  const filtered = state.books.filter(book => {
    if (state.filter !== 'all' && book.format !== state.filter) return false;
    if (!state.query) return true;
    const q = state.query.toLocaleLowerCase();
    return (book.title || '').toLocaleLowerCase().includes(q)
      || (book.author || '').toLocaleLowerCase().includes(q)
      || (book.name || '').toLocaleLowerCase().includes(q);
  });

  els.bookGrid.innerHTML = '';
  if (!filtered.length) {
    const note = document.createElement('div');
    note.className = 'no-results';
    note.textContent = state.query ? `没有找到与“${state.query}”匹配的书` : '这个格式下还没有书';
    els.bookGrid.append(note);
  }

  for (const book of filtered) {
    const card = document.createElement('article');
    card.className = 'book-card';
    card.tabIndex = 0;
    card.dataset.id = book.id;
    const cover = bookCoverMarkup(book);
    cover.querySelector('.book-cover').addEventListener('click', e => {
      e.stopPropagation();
      openBook(book);
    });
    const menu = document.createElement('button');
    menu.type = 'button';
    menu.className = 'book-menu';
    menu.title = '更多操作';
    menu.innerHTML = '<svg class="icon"><use href="#i-more"/></svg>';
    menu.addEventListener('click', e => {
      e.stopPropagation();
      showBookMenu(book);
    });
    cover.append(menu);

    const info = document.createElement('div');
    info.className = 'book-info';
    const h3 = document.createElement('h3');
    h3.textContent = book.title;
    const p = document.createElement('p');
    p.textContent = book.author || '未知作者';
    const bar = document.createElement('div');
    bar.className = 'book-progress';
    const fill = document.createElement('span');
    fill.style.width = `${Math.round((book.progress || 0) * 100)}%`;
    bar.append(fill);
    const meta = document.createElement('div');
    meta.className = 'book-meta';
    const left = document.createElement('span');
    left.className = 'read-state';
    left.textContent = book.progress > 0.001 ? `${Math.round(book.progress * 100)}%` : '未读';
    const right = document.createElement('span');
    right.textContent = formatBytes(book.size);
    meta.append(left, right);
    info.append(h3, p, bar, meta);
    card.append(cover, info);
    card.addEventListener('click', () => openBook(book));
    card.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openBook(book); }
    });
    els.bookGrid.append(card);
  }

  renderContinueCard();
}

function renderContinueCard() {
  if (!state.books.length) { els.continueCard.hidden = true; return; }
  const reading = state.books.filter(b => (b.progress || 0) > 0.001)
    .sort((a, b) => (b.lastReadAt || 0) - (a.lastReadAt || 0));
  const book = reading[0] || state.books[0];
  state.continueBook = book;
  els.continueCard.hidden = false;
  els.continueTitle.textContent = book.title;
  els.continueMeta.textContent = book.progress > 0.001
    ? `上次读到 ${(book.progress * 100).toFixed(1)}% · ${book.author || book.formatLabel}`
    : `刚刚加入书架 · ${book.formatLabel} · ${formatBytes(book.size)}`;
  els.continueProgress.style.width = `${Math.round((book.progress || 0) * 100)}%`;
  els.continueBtn.firstChild.textContent = book.progress > 0.001 ? '继续阅读' : '开始阅读';
  if (book.cover) {
    els.continueCover.classList.remove('is-fallback');
    els.continueCover.textContent = '';
    els.continueCover.style.backgroundImage = `url("${book.cover}")`;
    els.continueCover.style.backgroundSize = 'cover';
    els.continueCover.style.backgroundPosition = 'center';
  } else {
    els.continueCover.classList.add('is-fallback');
    els.continueCover.textContent = book.formatLabel || book.format.toUpperCase();
    els.continueCover.style.backgroundImage = '';
    els.continueCover.style.background = book.format === 'pdf'
      ? 'linear-gradient(145deg,#7d4433,#3c211a)'
      : 'linear-gradient(145deg,#405448,#1c2923)';
  }
}

async function showBookMenu(book) {
  const reviewCount = await countReviewsForBook(book.id).catch(() => 0);
  const actions = [
    { label: '打开', value: 'open', kind: 'primary' },
    { label: reviewCount ? `书评 (${reviewCount})` : '写书评', value: 'reviews' },
  ];
  if (reviewCount) actions.push({ label: '写新书评', value: 'new-review' });
  actions.push(
    { label: '重新关联文件', value: 'relink' },
    { label: '从书架移除', value: 'delete', kind: 'danger' },
    { label: '取消', value: null },
  );
  const action = await showModal({
    title: book.title,
    message: `${book.formatLabel || book.format} · ${formatBytes(book.size)}\n${book.author || '未知作者'}${reviewCount ? `\n已有 ${reviewCount} 篇书评` : ''}`,
    actions,
  });
  if (action === 'open') return openBook(book);
  if (action === 'reviews') return openReviews(book.id);
  if (action === 'new-review') return openReviewEditor(book.id);
  if (action === 'relink') return relinkBook(book);
  if (action === 'delete') {
    if (reviewCount) {
      const choice = await showModal({
        title: '从书架移除？',
        message: `只会移除《${book.title}》的书架记录、阅读进度和标注，不会删除电脑上的原文件。\n\n这本书有 ${reviewCount} 篇书评，可以选择保留。保留后仍可在「书评」中查看。`,
        actions: [
          { label: '取消', value: null },
          { label: '仅移除书籍，保留书评', value: 'keep' },
          { label: '移除书籍和书评', value: 'remove', kind: 'danger' },
        ],
      });
      if (!choice) return;
      if (choice === 'keep') {
        await saveReviewBookSnapshot(book);
      } else {
        await deleteReviewsForBook(book.id);
      }
      await deleteBook(book.id);
      state.books = state.books.filter(b => b.id !== book.id);
      state.fileCache.delete(book.id);
      renderLibrary();
      showToast(choice === 'keep' ? '已移除书籍，书评已保留' : '已移除书籍和书评');
      if (state.reviewsMode !== 'closed') refreshReviewsIfOpen();
      return;
    }
    const confirmed = await showModal({
      title: '从书架移除？',
      message: `只会移除《${book.title}》的书架记录和阅读进度，不会删除电脑上的原文件。`,
      actions: [
        { label: '取消', value: false },
        { label: '移除', value: true, kind: 'danger' },
      ],
    });
    if (!confirmed) return;
    await deleteBook(book.id);
    state.books = state.books.filter(b => b.id !== book.id);
    state.fileCache.delete(book.id);
    renderLibrary();
    showToast('已从书架移除');
  }
}

/* --------------------------------------------------------------- import */
const pickerTypes = [{
  description: '电子书',
  accept: {
    'application/epub+zip': ['.epub'],
    'application/pdf': ['.pdf'],
    'application/x-mobipocket-ebook': ['.mobi', '.azw', '.azw3', '.prc'],
  },
}];

async function pickFiles() {
  if (state.importing) { showToast('正在解析书籍，请稍候…'); return; }
  if (window.showOpenFilePicker) {
    try {
      const handles = await window.showOpenFilePicker({ multiple: true, types: pickerTypes });
      const entries = [];
      for (const handle of handles) {
        try { entries.push({ file: await handle.getFile(), handle }); }
        catch (err) { console.warn('读取文件失败', err); }
      }
      await importFiles(entries);
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return;
      console.warn('文件选择器不可用，回退到 input', err);
    }
  }
  els.fileInput.value = '';
  els.fileInput.click();
}

async function importFiles(entries, { autoOpen = true } = {}) {
  if (!entries.length || state.importing) return [];
  state.importing = true;
  const imported = [];
  try {
    for (let i = 0; i < entries.length; i++) {
      const { file, handle } = entries[i];
      if (!file) continue;
      showToast(`正在解析《${file.name}》…`, { duration: 0 });
      try {
        const book = await extractBook(file, handle);
        state.fileCache.set(book.id, file);
        const desktopPath = window.moyueDesktop?.getPathForFile?.(file);
        if (desktopPath) {
          book.filePath = desktopPath;
          await patchBook(book.id, { filePath: desktopPath });
        }
        imported.push(book);
      } catch (err) {
        console.error(err);
        showToast(`无法导入《${file.name}》：${err.message || '文件损坏或格式不受支持'}`, { error: true, duration: 5200 });
        await nextFrame();
      }
    }
    state.books = await listBooks();
    renderLibrary();
    if (imported.length === 1) {
      showToast(`已加入《${imported[0].title}》`, { duration: 1600 });
      if (autoOpen) await openBook(imported[0]);
    } else if (imported.length > 1) {
      showToast(`已加入 ${imported.length} 本书`);
    }
    return imported;
  } finally {
    state.importing = false;
    if (!imported.length) hideToast();
  }
}

async function pickFileFallback() {
  return new Promise(resolve => {
    state.fallbackPickActive = true;
    els.fileInput.value = '';
    const finish = file => {
      state.fallbackPickActive = false;
      els.fileInput.removeEventListener('change', onChange);
      resolve(file);
    };
    const onChange = () => finish(els.fileInput.files?.[0] || null);
    els.fileInput.addEventListener('change', onChange);
    els.fileInput.click();
  });
}

els.fileInput.addEventListener('change', async () => {
  if (state.fallbackPickActive) return;
  const files = [...(els.fileInput.files || [])];
  if (!files.length) return;
  await importFiles(files.map(file => ({ file, handle: null })));
});

async function relinkBook(book) {
  let file = null;
  let handle = null;
  if (window.showOpenFilePicker) {
    try {
      [handle] = await window.showOpenFilePicker({ multiple: false, types: pickerTypes });
      file = await handle.getFile();
    } catch (err) {
      if (err?.name === 'AbortError') return null;
    }
  }
  if (!file) file = await pickFileFallback();
  if (!file) return null;
  const lower = file.name.toLowerCase();
  const format = lower.endsWith('.pdf') ? 'pdf'
    : lower.endsWith('.epub') ? 'epub'
      : /\.(mobi|azw|azw3|prc)$/.test(lower) ? 'mobi' : book.format;
  const desktopPath = window.moyueDesktop?.getPathForFile?.(file);
  await patchBook(book.id, {
    name: file.name, size: file.size, lastModified: file.lastModified,
    format, formatLabel: FORMAT_LABEL[format] || file.name.split('.').pop().toUpperCase(),
    ...(desktopPath ? { filePath: desktopPath } : {}),
  });
  await saveHandle(book.id, handle);
  state.fileCache.set(book.id, file);
  const updated = await getBook(book.id);
  state.books = state.books.map(b => b.id === book.id ? { ...b, ...updated } : b);
  renderLibrary();
  showToast('已重新关联文件');
  return { file, book: updated };
}

/* ---------------------------------------------------------------- open */
async function resolveBookFile(book) {
  let file = state.fileCache.get(book.id) || null;
  if (!file) {
    try {
      const loaded = await loadFile(book);
      file = loaded.file;
    } catch (err) {
      console.warn('恢复文件句柄失败', err);
    }
  }
  if (file) return file;
  const choice = await showModal({
    title: '找不到原文件',
    message: '墨阅无法自动访问上次选择的文件。请重新选择《' + book.title + '》的原文件，阅读进度会保留。',
    actions: [
      { label: '取消', value: null },
      { label: '重新选择', value: 'pick', kind: 'primary' },
    ],
  });
  if (choice !== 'pick') return null;
  const relinked = await relinkBook(book);
  return relinked?.file || null;
}

function setLoading(text = '正在打开书籍…', hint = '') {
  els.readerLoadingText.textContent = text;
  els.readerLoadingHint.textContent = hint;
  els.readerLoading.classList.remove('is-hidden');
}

function hideLoading() {
  els.readerLoading.classList.add('is-hidden');
}

function showReaderShell(book) {
  document.querySelector('#app').classList.add('is-reading');
  document.body.classList.add('is-reading');
  els.libraryView.hidden = true;
  els.readerView.hidden = false;
  els.readerView.dataset.mode = book.format === 'pdf' ? 'pdf' : 'flow';
  els.readerView.dataset.theme = state.settings.theme;
  els.readerDocTitle.textContent = book.title;
  els.readerChapter.textContent = book.author || '';
  els.readerStage.innerHTML = '';
  els.readerStage.dataset.reader = '';
  els.progressSlider.value = Math.round((book.progress || 0) * 1000);
  els.progressLabel.textContent = `${((book.progress || 0) * 100).toFixed(1)}%`;
  els.progressDetail.textContent = '';
  closeDrawers();
  closeSearch();
  hideSelectionToolbar();
  els.annotationPopover.hidden = true;
  state.activeAnnotation = null;
  state.annotationSelection = null;
  state.annotations = [];
  updateAnnotationsBadge();
  setFixedLayoutUI(false);
  document.title = `${book.title} · 墨阅`;
}

function showLibrary() {
  closeAnnotationPopover();
  hideSelectionToolbar();
  saveCurrent(true);
  state.reader?.destroy?.();
  state.reader = null;
  state.mode = null;
  state.current = null;
  state.savedSignature = null;
  state.tocItems = [];
  state.tocCurrent = '';
  state.annotations = [];
  state.annotationSelection = null;
  state.activeAnnotation = null;
  updateAnnotationsBadge();
  els.readerStage.innerHTML = '';
  document.querySelector('#app').classList.remove('is-reading');
  document.body.classList.remove('is-reading');
  els.readerView.hidden = true;
  els.libraryView.hidden = false;
  els.readerView.dataset.mode = 'flow';
  setFixedLayoutUI(false);
  document.title = '墨阅 · 标注版';
  renderLibrary();
  els.libraryView.scrollTop = 0;
}

async function openBook(book) {
  if (!book || state.opening) return;
  state.opening = true;
  try {
    if (window.moyueDesktop?.isDesktop && !state.fileCache.has(book.id) && book.filePath) {
      state.opening = false;
      const opened = await window.moyueDesktop.openPath(book.filePath);
      if (opened) return;
      state.opening = true;
      showToast('原文件不存在或已被移动，请重新选择', { error: true, duration: 4200 });
    }
    const file = await resolveBookFile(book);
    if (!file) return;
    state.fileCache.set(book.id, file);
    showReaderShell(book);
    setLoading(
      book.format === 'pdf' ? '正在读取 PDF…' : '正在打开书籍…',
      book.format === 'mobi' && book.size > 120 * 1024 * 1024
        ? 'MOBI 需要解压全文，超大文件首次打开可能需要一点时间' : '',
    );
    await nextFrame();

    const current = await getBook(book.id) || book;
    state.current = current;
    refreshReviewCount();
    state.savedSignature = null;
    state.readerReady = false;
    state.annotationSelection = null;
    state.activeAnnotation = null;
    try { state.annotations = await listAnnotations(current.id); }
    catch (err) { console.warn('读取标注失败', err); state.annotations = []; }
    updateAnnotationsBadge();

    if (book.format === 'pdf') {
      state.mode = 'pdf';
      const reader = new PdfReader(els.readerStage, {
        onStatus: ({ text, hint }) => {
          if (!state.readerReady) setLoading(text, hint);
        },
        onProgress: info => {
          if (state.current?.id !== current.id || state.mode !== 'pdf') return;
          updatePdfUI(info);
        },
        onReady: () => { state.readerReady = true; hideLoading(); },
        onPassword: reason => askPassword(reason),
        getAnnotationsForPage: index => state.annotations.filter(annotation =>
          annotation.kind === 'pdf' && annotation.page === index + 1),
        onSelect: selection => handleAnnotationSelection(selection),
        onAnnotationClick: (annotation, clientRect) => showAnnotationPopover(annotation, clientRect),
        onPointerDown: handleReaderPointerDown,
        onNotice: message => showToast(message, { error: true }),
      });
      state.reader = reader;
      await reader.open(file, current);
      state.readerReady = true;
      hideLoading();
      if (state.current?.id !== current.id) return;
      updateAnnotationsBadge();
      await patchBook(current.id, { lastReadAt: Date.now() });
      await ensurePdfCover(reader, current);
    } else {
      state.mode = 'flow';
      const reader = new FlowReader(els.readerStage, state.settings, {
        onRelocate: detail => {
          if (state.current?.id !== current.id || state.mode !== 'flow') return;
          updateFlowUI(detail);
        },
        onLoad: ({ doc }) => {
          doc.addEventListener('keydown', handleKeydown);
        },
        getAnnotationsForIndex: index => state.annotations.filter(annotation =>
          annotation.kind === 'flow' && annotation.sectionIndex === index),
        onSelection: selection => handleAnnotationSelection(selection),
        onAnnotationClick: detail => handleFlowAnnotationClick(detail),
        onPointerDown: handleReaderPointerDown,
        onNotice: message => showToast(message, { error: true }),
      });
      state.reader = reader;
      await reader.open(file, current);
      state.readerReady = true;
      hideLoading();
      if (state.current?.id !== current.id) return;
      for (const annotation of state.annotations) {
        if (annotation.kind !== 'flow') continue;
        try {
          const resolved = reader.view.resolveCFI(annotation.cfi);
          annotation.sectionIndex = resolved.index;
        } catch { /* annotation no longer resolves in this book */ }
      }
      await reader.refreshAnnotations();
      updateAnnotationsBadge();
      setFixedLayoutUI(reader.isFixedLayout);
      if (reader.isFixedLayout) showToast('固定版式书籍：字号和分栏由原书版式决定', { duration: 5000 });
      await patchBook(current.id, { lastReadAt: Date.now() });
    }
    renderLibrary();
  } catch (err) {
    console.error('打开书籍失败', err);
    hideLoading();
    const message = err?.message || String(err);
    await showModal({
      title: '打开失败',
      message: `《${book.title}》无法打开。\n\n${message}\n\n提示：受 DRM 保护的书籍、损坏的文件或加密 PDF 可能无法读取。`,
      actions: [{ label: '返回书架', value: true, kind: 'primary' }],
    });
    showLibrary();
  } finally {
    state.opening = false;
  }
}

/* --------------------------------------------------------- progress UI */
function updateFlowUI(detail) {
  hideSelectionToolbar();
  closeAnnotationPopover();
  const fraction = clamp(Number(detail.fraction) || 0, 0, 1);
  els.progressSlider.value = Math.round(fraction * 1000);
  els.progressLabel.textContent = `${(fraction * 100).toFixed(1)}%`;
  const chapter = detail.tocItem?.label || '';
  els.readerChapter.textContent = chapter || state.current?.author || '';
  const page = detail.pageItem?.label ? `第 ${detail.pageItem.label} 页` : '';
  els.progressDetail.textContent = [chapter, page].filter(Boolean).join(' · ');
  state.tocCurrent = detail.tocItem?.href || '';
  updateTOCCurrent(state.tocCurrent);
  scheduleSave();
}

function updatePdfUI(info) {
  hideSelectionToolbar();
  closeAnnotationPopover();
  const percent = clamp(info.percent || 0, 0, 1);
  els.progressSlider.value = Math.round(percent * 1000);
  els.progressLabel.textContent = `${(percent * 100).toFixed(1)}%`;
  els.readerChapter.textContent = info.label || '';
  els.progressDetail.textContent = `${info.label || ''} · ${Math.round((info.zoom || 1) * 100)}%`;
  scheduleSave();
}

function scheduleSave() {
  if (state.saveTimer) return;
  state.saveTimer = setTimeout(() => {
    state.saveTimer = null;
    saveCurrent();
  }, 900);
}

async function saveCurrent(force = false) {
  const book = state.current;
  if (!book || !state.reader || !state.mode) return;
  let patch = null;
  if (state.mode === 'flow') {
    const detail = state.reader.lastDetail;
    if (!detail) return;
    patch = {
      progress: clamp(Number(detail.fraction) || 0, 0, 1),
      position: { cfi: detail.cfi || null, fraction: detail.fraction || 0 },
      chapter: detail.tocItem?.label || '',
    };
  } else {
    const pos = state.reader.getPosition?.();
    if (!pos) return;
    const pages = state.reader.numPages || 1;
    patch = {
      progress: clamp((pos.page - 1 + (pos.offset || 0)) / pages, 0, 1),
      position: pos,
      chapter: `第 ${pos.page} 页`,
    };
  }
  const signature = JSON.stringify(patch);
  if (!force && signature === state.savedSignature) return;
  state.savedSignature = signature;
  const lastReadAt = Date.now();
  const updated = await patchBook(book.id, { ...patch, lastReadAt });
  if (updated && state.current?.id === book.id) state.current = updated;
  const index = state.books.findIndex(b => b.id === book.id);
  if (index >= 0) state.books[index] = { ...state.books[index], ...patch, lastReadAt };
  if (updated && !force) maybePromptReview(updated);
}

/* ----------------------------------------------------------------- toc */
function openDrawer(drawer) {
  closeAnnotationPopover();
  hideSelectionToolbar();
  closeDrawers();
  drawer.classList.add('is-open');
  els.drawerBackdrop.classList.add('is-open');
}

function closeDrawers() {
  for (const drawer of [els.tocDrawer, els.notesDrawer, els.settingsDrawer]) drawer.classList.remove('is-open');
  els.drawerBackdrop.classList.remove('is-open');
}

function updateTOCCurrent(href) {
  for (const btn of els.tocList.querySelectorAll('.toc-item')) {
    btn.classList.toggle('is-current', !!href && btn.dataset.href === href);
  }
}

async function openTOC() {
  if (!state.reader) return;
  els.tocList.innerHTML = '';
  const titleEl = els.tocDrawer.querySelector('.drawer-head h2');
  const kicker = els.tocDrawer.querySelector('.drawer-head .kicker');
  if (state.mode === 'pdf') {
    titleEl.textContent = '文档大纲';
    kicker.textContent = 'OUTLINE';
    openDrawer(els.tocDrawer);
    els.tocList.innerHTML = '<div class="toc-empty">正在读取大纲…</div>';
    const items = await state.reader.getOutline();
    const flat = [];
    const walk = (list, depth = 0) => {
      for (const item of list || []) {
        flat.push({ label: item.title || '未命名章节', dest: item.dest, depth });
        if (item.items?.length) walk(item.items, depth + 1);
      }
    };
    walk(items);
    els.tocList.innerHTML = '';
    if (!flat.length) {
      els.tocList.innerHTML = '<div class="toc-empty">这份 PDF 没有内置大纲。<br>可以拖动底部进度条快速跳转。</div>';
      return;
    }
    for (const item of flat) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toc-item';
      btn.style.setProperty('--depth', item.depth);
      btn.append(Object.assign(document.createElement('span'), { className: 'toc-dot' }));
      btn.append(document.createTextNode(item.label));
      btn.addEventListener('click', async () => {
        await state.reader.goToDestination(item.dest);
        if (innerWidth < 820) closeDrawers();
      });
      els.tocList.append(btn);
    }
    return;
  }

  titleEl.textContent = '目录';
  kicker.textContent = 'CONTENTS';
  openDrawer(els.tocDrawer);
  els.tocList.innerHTML = '<div class="toc-empty">正在读取目录…</div>';
  const toc = await state.reader.getTOC();
  state.tocItems = flattenTOC(toc);
  els.tocList.innerHTML = '';
  if (!state.tocItems.length) {
    els.tocList.innerHTML = '<div class="toc-empty">这本书没有目录信息。</div>';
    return;
  }
  for (const item of state.tocItems) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toc-item';
    btn.style.setProperty('--depth', item.depth || 0);
    btn.dataset.href = item.href || '';
    btn.append(Object.assign(document.createElement('span'), { className: 'toc-dot' }));
    btn.append(document.createTextNode(item.label || '未命名章节'));
    btn.addEventListener('click', async () => {
      try {
        if (item.href) await state.reader.goTo(item.href);
        else if (Number.isInteger(item.index)) await state.reader.goTo(item.index);
        if (innerWidth < 820) closeDrawers();
      } catch (err) {
        console.warn('目录跳转失败', err);
      }
    });
    els.tocList.append(btn);
  }
  updateTOCCurrent(state.tocCurrent);
}

/* ---------------------------------------------------------------- search */
function openSearch() {
  closeDrawers();
  els.searchPanel.hidden = false;
  els.searchInput.placeholder = state.mode === 'pdf' ? '搜索 PDF 文本…' : '搜索全书内容…';
  els.searchStatus.textContent = '输入关键词后按 Enter';
  els.searchResults.innerHTML = '';
  state.searchCount = 0;
  setTimeout(() => els.searchInput.focus(), 40);
}

function closeSearch() {
  state.searchToken++;
  state.reader?.cancelSearch?.();
  els.searchPanel.hidden = true;
  els.searchResults.innerHTML = '';
}

function appendHighlighted(container, text, query) {
  if (!query) { container.append(document.createTextNode(text)); return; }
  const lower = text.toLocaleLowerCase();
  const needle = query.toLocaleLowerCase();
  let pos = 0;
  while (pos < text.length) {
    const at = lower.indexOf(needle, pos);
    if (at < 0) break;
    if (at > pos) container.append(document.createTextNode(text.slice(pos, at)));
    const mark = document.createElement('mark');
    mark.textContent = text.slice(at, at + query.length);
    container.append(mark);
    pos = at + query.length;
  }
  if (pos < text.length) container.append(document.createTextNode(text.slice(pos)));
}

function addSearchResult({ label, excerpt, query, onClick }) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'search-result';
  const labelEl = document.createElement('span');
  labelEl.className = 'sr-label';
  labelEl.textContent = label;
  const textEl = document.createElement('span');
  textEl.className = 'sr-excerpt';
  appendHighlighted(textEl, excerpt, query);
  btn.append(labelEl, textEl);
  btn.addEventListener('click', onClick);
  els.searchResults.append(btn);
}

async function runSearch() {
  const query = els.searchInput.value.trim();
  if (!query || !state.reader) return;
  const token = ++state.searchToken;
  state.searchCount = 0;
  els.searchResults.innerHTML = '';
  els.searchStatus.textContent = '正在搜索…';

  if (state.mode === 'pdf') {
    try {
      for await (const item of state.reader.search(query, token)) {
        if (token !== state.searchToken) return;
        if (item.progress != null) {
          els.searchStatus.textContent = `正在搜索… ${Math.round(item.progress * 100)}%（第 ${item.page} 页）`;
          continue;
        }
        state.searchCount++;
        addSearchResult({
          label: `第 ${item.page} 页`,
          excerpt: item.excerpt,
          query,
          onClick: () => state.reader.goToPage(item.page),
        });
      }
      els.searchStatus.textContent = state.searchCount
        ? `找到 ${state.searchCount} 处匹配` : '没有找到匹配内容';
    } catch (err) {
      console.warn('PDF 搜索失败', err);
      els.searchStatus.textContent = '搜索失败，请重试';
    }
    return;
  }

  await state.reader.search(query, event => {
    if (token !== state.searchToken) return;
    if (event.type === 'progress') {
      els.searchStatus.textContent = `正在搜索… ${Math.round((event.value || 0) * 100)}%`;
    } else if (event.type === 'results') {
      for (const item of event.items) {
        state.searchCount++;
        addSearchResult({
          label: event.label || '正文',
          excerpt: item.excerpt || '',
          query,
          onClick: () => state.reader.goToSearch(item.cfi),
        });
      }
    } else if (event.type === 'done') {
      els.searchStatus.textContent = state.searchCount
        ? `找到 ${state.searchCount} 处匹配` : '没有找到匹配内容';
    } else if (event.type === 'error') {
      els.searchStatus.textContent = '搜索失败，请重试';
    }
  }, token);
}

/* --------------------------------------------------------------- pdf UI */
async function openPdfOutlineIfAny() {
  if (state.mode !== 'pdf') return;
  await openTOC();
}

/* ------------------------------------------------------------- keyboard */
function handleKeydown(event) {
  const key = event.key;
  if (key === 'Escape') {
    if (!els.modal.hidden) { closeModal(null); event.preventDefault(); return; }
    if (!els.annotationPopover.hidden) { closeAnnotationPopover(); event.preventDefault(); return; }
    if (!els.selectionToolbar.hidden) { hideSelectionToolbar(); event.preventDefault(); return; }
    if (!els.searchPanel.hidden) { closeSearch(); event.preventDefault(); return; }
    if (els.tocDrawer.classList.contains('is-open') || els.notesDrawer.classList.contains('is-open')
      || els.settingsDrawer.classList.contains('is-open')) {
      closeDrawers(); event.preventDefault(); return;
    }
    if (!els.readerView.hidden) { event.preventDefault(); showLibrary(); }
    return;
  }
  if (els.readerView.hidden) return;
  if (state.activeAnnotation && event.target === els.apNote
    && (event.ctrlKey || event.metaKey) && key === 'Enter') {
    event.preventDefault();
    flushAnnotationNote().then(() => closeAnnotationPopover({ flush: false }));
    return;
  }
  if (event.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
  if (event.ctrlKey || event.metaKey) {
    if (key.toLowerCase() === 'f') { event.preventDefault(); openSearch(); }
    return;
  }
  if (key === 'ArrowLeft' || key === 'PageUp' || key === 'h') {
    event.preventDefault();
    state.mode === 'pdf' ? state.reader?.prevPage() : state.reader?.prev();
  } else if (key === 'ArrowRight' || key === 'PageDown' || key === ' ' || key === 'l') {
    event.preventDefault();
    state.mode === 'pdf' ? state.reader?.nextPage() : state.reader?.next();
  } else if (key === 'Home') {
    event.preventDefault();
    state.mode === 'pdf' ? state.reader?.goToPage(1) : state.reader?.goToFraction(0);
  } else if (key === 'End') {
    event.preventDefault();
    state.mode === 'pdf' ? state.reader?.goToPage(state.reader.numPages) : state.reader?.goToFraction(1);
  } else if (key === 't' || key === 'T') {
    event.preventDefault(); openTOC();
  } else if (key === 'n' || key === 'N') {
    event.preventDefault(); openNotes();
  } else if ((key === 's' || key === 'S') && state.mode === 'flow') {
    event.preventDefault(); openDrawer(els.settingsDrawer);
  } else if (key === 'f' || key === 'F') {
    event.preventDefault(); toggleFullscreen();
  }
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen?.();
  else document.documentElement.requestFullscreen?.().catch(() => {});
}

/* ------------------------------------------------------------- controls */
$('#open-btn').addEventListener('click', pickFiles);
$('#head-import-btn').addEventListener('click', pickFiles);
$('#empty-open-btn').addEventListener('click', pickFiles);
$('#reader-back').addEventListener('click', showLibrary);
$('#prev-btn').addEventListener('click', () => state.mode === 'pdf' ? state.reader?.prevPage() : state.reader?.prev());
$('#next-btn').addEventListener('click', () => state.mode === 'pdf' ? state.reader?.nextPage() : state.reader?.next());
$('#toc-btn').addEventListener('click', openTOC);
$('#notes-btn').addEventListener('click', openNotes);
$('#review-btn').addEventListener('click', () => {
  if (state.current) openReviews(state.current.id);
});
els.reviewsClose.addEventListener('click', () => closeReviews());
els.reviewsBack.addEventListener('click', () => reviewBack());
els.reviewsNew.addEventListener('click', () => {
  if (state.reviewsBookId) openReviewEditor(state.reviewsBookId);
});
els.exportAnnotationsBtn.addEventListener('click', exportAnnotationsToFile);
els.importAnnotationsBtn.addEventListener('click', () => {
  if (state.annotationImporting) return;
  els.annotationImportInput.value = '';
  els.annotationImportInput.click();
});
els.annotationImportInput.addEventListener('change', () => {
  const file = els.annotationImportInput.files?.[0];
  if (file) importAnnotationsFile(file);
});
$('#pdf-outline-btn').addEventListener('click', openPdfOutlineIfAny);
$('#search-btn').addEventListener('click', openSearch);
$('#search-close').addEventListener('click', closeSearch);
$('#settings-btn').addEventListener('click', () => openDrawer(els.settingsDrawer));
$('#fullscreen-btn').addEventListener('click', toggleFullscreen);
$('#pdf-zoom-in').addEventListener('click', () => state.reader?.zoomIn?.());
$('#pdf-zoom-out').addEventListener('click', () => state.reader?.zoomOut?.());
$('#pdf-fit').addEventListener('click', () => state.reader?.fitWidth?.());
$('#pdf-rotate').addEventListener('click', () => state.reader?.rotate?.());
$('#continue-btn').addEventListener('click', () => state.continueBook && openBook(state.continueBook));

for (const btn of $$('.st-color')) {
  btn.addEventListener('click', () => createAnnotationFromSelection(btn.dataset.color));
}
$('#st-note').addEventListener('click', () => createAnnotationFromSelection(state.lastAnnotationColor, { focusNote: true }));
$('#st-close').addEventListener('click', () => hideSelectionToolbar());
els.selectionToolbar.addEventListener('mousedown', event => {
  // Keep the iframe's text selection alive while the toolbar is clicked.
  event.preventDefault();
});

els.apClose.addEventListener('click', () => closeAnnotationPopover());
els.apSave.addEventListener('click', () => {
  flushAnnotationNote().then(() => closeAnnotationPopover({ flush: false }));
});
els.apDelete.addEventListener('click', () => {
  if (state.activeAnnotation) deleteAnnotationRecord(state.activeAnnotation);
});
els.apNote.addEventListener('input', scheduleAnnotationNoteSave);
els.apNote.addEventListener('blur', scheduleAnnotationNoteSave);
els.apNote.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
    event.preventDefault();
    flushAnnotationNote().then(() => closeAnnotationPopover({ flush: false }));
  }
});

document.addEventListener('mousedown', event => {
  if (!els.selectionToolbar.hidden
    && !els.selectionToolbar.contains(event.target)
    && !els.annotationPopover.contains(event.target)) {
    hideSelectionToolbar();
  }
  if (els.annotationPopover.hidden) return;
  if (els.annotationPopover.contains(event.target) || els.selectionToolbar.contains(event.target)) return;
  closeAnnotationPopover();
});
window.addEventListener('resize', () => hideSelectionToolbar());

$('#progress-slider').addEventListener('change', event => {
  const value = Number(event.target.value) / 1000;
  if (state.mode === 'pdf' && state.reader) {
    const page = Math.round(value * (state.reader.numPages - 1)) + 1;
    state.reader.goToPage(page, { smooth: false });
  } else {
    state.reader?.goToFraction(value);
  }
});

$('#format-filters').addEventListener('click', event => {
  const chip = event.target.closest('.chip');
  if (!chip) return;
  state.filter = chip.dataset.format;
  for (const c of $$('#format-filters .chip')) c.classList.toggle('is-active', c === chip);
  renderLibrary();
});

$('#library-search-input').addEventListener('input', event => {
  state.query = event.target.value.trim();
  renderLibrary();
});

$('#search-input').addEventListener('keydown', event => {
  if (event.key === 'Enter') { event.preventDefault(); runSearch(); }
});

for (const btn of $$('.theme-swatch')) {
  btn.addEventListener('click', () => updateSettings({ theme: btn.dataset.theme }));
}
$('#flow-seg').addEventListener('click', event => {
  const btn = event.target.closest('button[data-flow]');
  if (btn) updateSettings({ flow: btn.dataset.flow });
});
$('#font-seg').addEventListener('click', event => {
  const btn = event.target.closest('button[data-font]');
  if (btn) updateSettings({ font: btn.dataset.font });
});
$('#column-seg').addEventListener('click', event => {
  const btn = event.target.closest('button[data-columns]');
  if (btn) updateSettings({ columns: Number(btn.dataset.columns) });
});
$('#font-size').addEventListener('input', event => {
  $('#font-size-val').textContent = `${event.target.value} px`;
});
$('#font-size').addEventListener('change', event => updateSettings({ fontSize: Number(event.target.value) }));
$('#line-height').addEventListener('input', event => {
  $('#line-height-val').textContent = Number(event.target.value).toFixed(2);
});
$('#line-height').addEventListener('change', event => updateSettings({ lineHeight: Number(event.target.value) }));
$('#page-margin').addEventListener('input', event => {
  $('#page-margin-val').textContent = `${event.target.value} px`;
});
$('#page-margin').addEventListener('change', event => updateSettings({ margin: Number(event.target.value) }));
$('#justify-toggle').addEventListener('change', event => updateSettings({ justify: event.target.checked }));
$('#wheel-turn-toggle').addEventListener('change', event => updateSettings({ wheelTurn: event.target.checked }));
$('#settings-reset').addEventListener('click', () => {
  state.settings = defaultSettings();
  saveSettings(state.settings);
  applySettingsUI();
  state.reader?.applySettings?.(state.settings);
});
$('#settings-reset').addEventListener('click', () => showToast('已恢复默认阅读设置'));

for (const btn of $$('[data-close-drawer]')) btn.addEventListener('click', closeDrawers);
els.drawerBackdrop.addEventListener('click', closeDrawers);

$('#mobile-menu-btn').addEventListener('click', event => {
  event.stopPropagation();
  els.sidebar.classList.toggle('is-open');
});
document.addEventListener('click', event => {
  if (innerWidth <= 820 && els.sidebar.classList.contains('is-open')
    && !els.sidebar.contains(event.target) && !event.target.closest('#mobile-menu-btn')) {
    els.sidebar.classList.remove('is-open');
  }
});

for (const btn of $$('.nav-item')) {
  btn.addEventListener('click', async () => {
    for (const b of $$('.nav-item')) b.classList.toggle('is-active', b === btn);
    els.sidebar.classList.remove('is-open');
    if (btn.dataset.nav === 'reviews') {
      openReviews();
      return;
    }
    if (btn.dataset.nav === 'library' || btn.dataset.nav === 'recent') {
      state.filter = 'all';
      for (const c of $$('#format-filters .chip')) c.classList.toggle('is-active', c.dataset.format === 'all');
      state.query = '';
      $('#library-search-input').value = '';
      renderLibrary();
      els.libraryView.scrollTo({ top: 0, behavior: 'smooth' });
      if (btn.dataset.nav === 'recent') showToast('已按最近阅读排序');
    } else {
      const actions = [];
      if (window.moyueDesktop?.isDesktop) {
        actions.push({ label: '默认应用设置', value: 'defaults' });
      }
      actions.push({ label: '知道了', value: true, kind: 'primary' });
      const choice = await showModal({
        title: '关于墨阅',
        message: '墨阅 · 标注版是一个本地优先的电子书阅读器，支持 EPUB、MOBI 与 PDF，并针对 200MB 以上的大文件做了分块读取优化。\n\n选中任意文字即可用五种颜色标注、写笔记；点击高亮或重新选中同一段文字可查看、修改笔记。所有标注和笔记保存在本机，并可在「标注与笔记」抽屉里导出/导入 JSON 备份。\n\n快捷键：←/→ 或鼠标滚轮翻页，T 目录，N 标注与笔记，S 设置，Ctrl+F 搜索，F 全屏，Esc 返回。',
        actions,
      });
      if (choice === 'defaults') window.moyueDesktop?.openDefaultApps?.();
    }
  });
}

/* ------------------------------------------------------------- drag/drop */
let dragDepth = 0;
const isFileDrag = event => [...(event.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', event => {
  if (!isFileDrag(event)) return;
  event.preventDefault();
  dragDepth++;
  els.dropOverlay.classList.add('is-drag');
});
window.addEventListener('dragover', event => {
  if (!isFileDrag(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
});
window.addEventListener('dragleave', event => {
  if (!isFileDrag(event)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) els.dropOverlay.classList.remove('is-drag');
});
window.addEventListener('drop', async event => {
  if (!isFileDrag(event)) return;
  event.preventDefault();
  dragDepth = 0;
  els.dropOverlay.classList.remove('is-drag');
  const items = [...event.dataTransfer.items].filter(item => item.kind === 'file');
  const files = items.map(item => item.getAsFile()).filter(Boolean);
  const handles = items.map(item => item.getAsFileSystemHandle?.() || Promise.resolve(null));
  const entries = [];
  for (let i = 0; i < files.length; i++) {
    let handle = null;
    try { handle = await handles[i]; } catch { /* ignore */ }
    entries.push({ file: files[i], handle });
  }
  if (!entries.length) { showToast('没有检测到可导入的文件', { error: true }); return; }
  await importFiles(entries);
});

/* --------------------------------------------------------------- reviews */
const reviewDateLabel = value => {
  const date = new Date(Number(value) || Date.now());
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

const reviewExcerpt = body => String(body || '')
  .replace(/^#{2,3}\s+/gm, '')
  .replace(/\s+/g, ' ')
  .trim();

function getReviewBookInfo(bookId) {
  const live = state.books.find(item => item.id === bookId);
  const snapshot = state.reviewBooks.find(item => item.bookId === bookId);
  if (live) {
    return {
      ...snapshot,
      ...live,
      bookId,
      cover: live.cover || snapshot?.cover || null,
      orphan: false,
    };
  }
  if (snapshot) return { ...snapshot, orphan: true };
  return {
    bookId,
    title: '未知书籍',
    author: '',
    format: '',
    formatLabel: 'BOOK',
    cover: null,
    orphan: true,
  };
}

function reviewCoverElement(book) {
  const wrap = document.createElement('div');
  wrap.className = 'review-book-cover';
  if (book.cover) {
    const img = document.createElement('img');
    img.src = book.cover;
    img.alt = '';
    img.loading = 'lazy';
    wrap.append(img);
    return wrap;
  }
  const fallback = document.createElement('div');
  fallback.className = 'cover-fallback';
  fallback.dataset.format = book.format || '';
  const top = document.createElement('span');
  top.className = 'cf-top';
  top.textContent = 'MOYUE';
  const title = document.createElement('span');
  title.className = 'cf-title';
  title.textContent = book.title || '未命名';
  const bottom = document.createElement('span');
  bottom.className = 'cf-bottom';
  const format = document.createElement('span');
  format.className = 'cf-format';
  format.textContent = book.formatLabel || book.format || 'BOOK';
  bottom.append(format);
  fallback.append(top, title, bottom);
  wrap.append(fallback);
  return wrap;
}

async function loadReviewData() {
  try {
    [state.reviews, state.reviewBooks] = await Promise.all([listReviews(), listReviewBooks()]);
  } catch (err) {
    console.warn('读取书评失败', err);
    state.reviews = [];
    state.reviewBooks = [];
  }
}

async function refreshReviewCount() {
  if (!els.reviewBtn) return;
  if (!state.current) {
    els.reviewBtn.hidden = true;
    return;
  }
  els.reviewBtn.hidden = false;
  try {
    const count = await countReviewsForBook(state.current.id);
    els.reviewCount.textContent = String(count);
    els.reviewCount.hidden = count === 0;
    els.reviewBtn.title = count ? `本书书评 (${count})` : '本书书评';
  } catch {
    els.reviewCount.hidden = true;
  }
}

async function refreshReviewsIfOpen() {
  if (els.reviewsOverlay.hidden) return;
  await loadReviewData();
  if (state.reviewsMode === 'list') renderReviewList();
}

function openReviews(bookId = null) {
  closeDrawers();
  closeSearch();
  closeAnnotationPopover();
  hideSelectionToolbar();
  state.reviewsBookId = bookId || null;
  state.reviewsMode = 'list';
  els.reviewsOverlay.hidden = false;
  els.reviewsNew.hidden = !bookId;
  els.reviewsHeading.textContent = bookId ? `《${getReviewBookInfo(bookId).title}》的书评` : '我的书评';
  loadReviewData().then(renderReviewList);
}

function closeReviews() {
  if (state.reviewSaveTimer) {
    clearTimeout(state.reviewSaveTimer);
    state.reviewSaveTimer = null;
  }
  if (state.reviewsMode === 'editor') saveReviewDraft().catch(() => {});
  state.reviewsMode = 'closed';
  els.reviewsOverlay.hidden = true;
  for (const page of state.reviewImagePages) {
    if (page.dataUrl) { /* data URLs need no revoke */ }
  }
  state.reviewImagePages = [];
}

async function reviewBack() {
  if (state.reviewsMode === 'share') {
    const review = state.reviewDraft;
    if (review) openReviewEditor(review.bookId, review.id);
    return;
  }
  if (state.reviewsMode === 'editor') {
    await saveReviewDraft();
    const bookId = state.reviewDraft?.bookId || state.reviewsBookId;
    state.reviewsMode = 'list';
    state.reviewsBookId = bookId || null;
    els.reviewsNew.hidden = !bookId;
    els.reviewsHeading.textContent = bookId ? `《${getReviewBookInfo(bookId).title}》的书评` : '我的书评';
    await loadReviewData();
    renderReviewList();
    return;
  }
  closeReviews();
}

function renderReviewList() {
  const body = els.reviewsBody;
  body.replaceChildren();
  const page = document.createElement('div');
  page.className = 'reviews-page';
  body.append(page);
  const scopedId = state.reviewsBookId;
  const reviews = scopedId
    ? state.reviews.filter(item => item.bookId === scopedId)
    : state.reviews;

  if (!scopedId) {
    const intro = document.createElement('div');
    intro.className = 'reviews-intro';
    const text = document.createElement('p');
    text.innerHTML = '把读完一本书后的想法留在这里。每本书可以写多篇书评，长图可以直接保存分享。';
    intro.append(text);
    page.append(intro);
  }

  if (!reviews.length) {
    const empty = document.createElement('div');
    empty.className = 'reviews-empty';
    empty.innerHTML = `<svg class="icon"><use href="#i-pen"/></svg>
      <h3>${scopedId ? '这本书还没有书评' : '还没有书评'}</h3>
      <p>${scopedId ? '写下第一篇书评，或随时回来继续修改。' : '读完一本书后，为它留下一点文字。'}</p>`;
    if (scopedId) {
      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'btn btn-primary';
      add.textContent = '写第一篇书评';
      add.addEventListener('click', () => openReviewEditor(scopedId));
      empty.append(add);
    }
    page.append(empty);
    return;
  }

  const groups = new Map();
  for (const review of reviews) {
    if (!groups.has(review.bookId)) groups.set(review.bookId, []);
    groups.get(review.bookId).push(review);
  }
  const ordered = [...groups.entries()].sort((a, b) => {
    const latest = list => Math.max(...list.map(item => item.updatedAt || item.createdAt || 0));
    return latest(b[1]) - latest(a[1]);
  });
  for (const [bookId, list] of ordered) {
    page.append(buildReviewGroup(bookId, list, !scopedId));
  }
}

function buildReviewGroup(bookId, reviews, clickableHeader) {
  const book = getReviewBookInfo(bookId);
  const group = document.createElement('section');
  group.className = 'review-book-group';
  const head = document.createElement('header');
  head.className = 'review-book-head';
  head.append(reviewCoverElement(book));
  const info = document.createElement('div');
  info.className = 'review-book-info';
  const title = document.createElement('h3');
  title.textContent = book.title || '未知书籍';
  const meta = document.createElement('p');
  const author = book.author || '未知作者';
  meta.textContent = `${author}${book.formatLabel ? ` · ${book.formatLabel}` : ''}`;
  info.append(title, meta);
  head.append(info);
  const badges = document.createElement('div');
  badges.className = 'review-book-meta';
  const count = document.createElement('span');
  count.className = 'review-count-pill';
  count.textContent = `${reviews.length} 篇`;
  badges.append(count);
  if (book.orphan) {
    const orphan = document.createElement('span');
    orphan.className = 'review-orphan-pill';
    orphan.textContent = '书籍已从书架移除';
    badges.append(orphan);
  }
  head.append(badges);
  if (clickableHeader) {
    head.style.cursor = 'pointer';
    head.addEventListener('click', () => openReviews(bookId));
  }
  group.append(head);

  const cards = document.createElement('div');
  cards.className = 'review-cards';
  for (const review of reviews) cards.append(buildReviewCard(review, book));
  group.append(cards);
  return group;
}

function buildReviewCard(review, book) {
  const card = document.createElement('article');
  card.className = 'review-card';
  const main = document.createElement('div');
  main.className = 'review-card-main';
  const title = document.createElement('h4');
  title.textContent = review.title || '无题书评';
  const excerpt = document.createElement('p');
  excerpt.className = 'review-card-excerpt';
  excerpt.textContent = reviewExcerpt(review.body) || '（空正文）';
  const meta = document.createElement('div');
  meta.className = 'review-card-meta';
  meta.textContent = `更新于 ${reviewDateLabel(review.updatedAt || review.createdAt)}`;
  main.append(title, excerpt, meta);
  main.addEventListener('click', () => openReviewEditor(review.bookId, review.id));
  card.append(main);

  const actions = document.createElement('div');
  actions.className = 'review-card-actions';
  const edit = document.createElement('button');
  edit.type = 'button';
  edit.className = 'icon-btn';
  edit.title = '编辑书评';
  edit.innerHTML = '<svg class="icon"><use href="#i-pen"/></svg>';
  edit.addEventListener('click', event => { event.stopPropagation(); openReviewEditor(review.bookId, review.id); });
  const image = document.createElement('button');
  image.type = 'button';
  image.className = 'icon-btn';
  image.title = '生成分享长图';
  image.innerHTML = '<svg class="icon"><use href="#i-image"/></svg>';
  image.addEventListener('click', event => { event.stopPropagation(); openReviewShare(review); });
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'icon-btn';
  remove.title = '删除书评';
  remove.innerHTML = '<svg class="icon"><use href="#i-trash"/></svg>';
  remove.addEventListener('click', async event => {
    event.stopPropagation();
    const confirmed = await showModal({
      title: '删除这篇书评？',
      message: `《${review.title || '无题书评'}》将从本地删除，无法恢复。`,
      actions: [{ label: '取消', value: false }, { label: '删除', value: true, kind: 'danger' }],
    });
    if (!confirmed) return;
    await deleteReview(review.id);
    await loadReviewData();
    renderReviewList();
    refreshReviewCount();
    showToast('已删除书评');
  });
  actions.append(edit, image, remove);
  card.append(actions);
  return card;
}

function getReviewDraftBook(bookId) {
  return getReviewBookInfo(bookId);
}

function scheduleReviewSave() {
  if (state.reviewSaveTimer) clearTimeout(state.reviewSaveTimer);
  state.reviewSaveTimer = setTimeout(() => {
    state.reviewSaveTimer = null;
    saveReviewDraft();
  }, 650);
}

async function saveReviewDraft({ quiet = true } = {}) {
  const draft = state.reviewDraft;
  if (!draft) return null;
  const title = String(draft.title || '').trim();
  const body = String(draft.body || '');
  const status = els.reviewsBody.querySelector('#review-save-state');
  if (!title && !body.trim()) {
    if (status) status.textContent = '尚未填写';
    return null;
  }
  const now = Date.now();
  const record = {
    id: draft.id,
    bookId: draft.bookId,
    title,
    body,
    background: draft.background || 'cream',
    createdAt: draft.createdAt || now,
    updatedAt: now,
  };
  state.reviewSaveChain = (state.reviewSaveChain || Promise.resolve()).then(async () => {
    await putReview(record);
    const info = getReviewDraftBook(draft.bookId);
    await saveReviewBookSnapshot({
      id: draft.bookId,
      title: info.title,
      author: info.author,
      format: info.format,
      formatLabel: info.formatLabel,
      cover: info.cover,
      coverSource: info.cover ? 'book-cover' : 'fallback',
    });
    if (state.reviewDraft?.id === draft.id) {
      state.reviewDraft.createdAt = record.createdAt;
      state.reviewDraft.updatedAt = record.updatedAt;
      state.reviewPersisted = true;
      const stateEl = els.reviewsBody.querySelector('#review-save-state');
      if (stateEl) stateEl.textContent = '已保存到本地';
    }
    await loadReviewData();
    refreshReviewCount();
  }).catch(err => {
    console.error('保存书评失败', err);
    const stateEl = els.reviewsBody.querySelector('#review-save-state');
    if (stateEl) stateEl.textContent = '保存失败';
  });
  await state.reviewSaveChain;
  if (!quiet) showToast('书评已保存');
  return record;
}

async function openReviewEditor(bookId, reviewId = null) {
  await loadReviewData();
  const info = getReviewDraftBook(bookId);
  let review;
  if (reviewId) {
    review = await getReview(reviewId);
    if (!review) { showToast('书评不存在', { error: true }); return; }
  } else {
    const now = Date.now();
    review = {
      id: crypto.randomUUID ? crypto.randomUUID() : `review-${now}-${Math.random().toString(16).slice(2)}`,
      bookId,
      title: '',
      body: '',
      background: 'cream',
      createdAt: now,
      updatedAt: now,
    };
  }
  state.reviewDraft = { ...review };
  state.reviewPersisted = Boolean(reviewId);
  state.reviewsBookId = bookId;
  state.reviewsMode = 'editor';
  state.reviewSaveTimer = null;
  els.reviewsOverlay.hidden = false;
  els.reviewsNew.hidden = true;
  els.reviewsHeading.textContent = reviewId ? '编辑书评' : '写书评';
  renderReviewEditor(info, state.reviewDraft);
}

function renderReviewEditor(book, draft) {
  const body = els.reviewsBody;
  body.replaceChildren();
  const page = document.createElement('div');
  page.className = 'reviews-page';
  const editor = document.createElement('div');
  editor.className = 'review-editor';

  const head = document.createElement('div');
  head.className = 'review-editor-head';
  head.append(reviewCoverElement(book));
  const headInfo = document.createElement('div');
  const h3 = document.createElement('h3');
  h3.textContent = book.title || '未知书籍';
  const p = document.createElement('p');
  p.textContent = `${book.author || '未知作者'}${book.formatLabel ? ` · ${book.formatLabel}` : ''}`;
  headInfo.append(h3, p);
  head.append(headInfo);
  editor.append(head);

  const form = document.createElement('form');
  form.className = 'review-form';
  form.addEventListener('submit', event => event.preventDefault());

  const titleField = document.createElement('div');
  titleField.className = 'review-field';
  const titleLabel = document.createElement('label');
  titleLabel.textContent = '标题';
  const titleInput = document.createElement('input');
  titleInput.className = 'review-title-input';
  titleInput.type = 'text';
  titleInput.placeholder = '给这篇书评一个名字';
  titleInput.value = draft.title || '';
  titleField.append(titleLabel, titleInput);

  const bodyField = document.createElement('div');
  bodyField.className = 'review-field';
  const tools = document.createElement('div');
  tools.className = 'review-editor-tools';
  const bodyLabel = document.createElement('label');
  bodyLabel.textContent = '正文';
  const insertHeading = document.createElement('button');
  insertHeading.type = 'button';
  insertHeading.className = 'text-btn';
  insertHeading.textContent = '插入副标题';
  tools.append(bodyLabel, insertHeading);
  const bodyInput = document.createElement('textarea');
  bodyInput.className = 'review-body-input';
  bodyInput.placeholder = '写下你的想法……\n\n用“插入副标题”或输入 ## 可以分段。';
  bodyInput.value = draft.body || '';
  const count = document.createElement('div');
  count.className = 'review-editor-tools';
  const charCount = document.createElement('span');
  charCount.className = 'review-char-count';
  const saveState = document.createElement('span');
  saveState.className = 'review-save-state';
  saveState.id = 'review-save-state';
  saveState.textContent = '自动保存';
  count.append(charCount, saveState);
  bodyField.append(tools, bodyInput, count);

  const backgroundField = document.createElement('div');
  backgroundField.className = 'review-field';
  const bgLabel = document.createElement('label');
  bgLabel.textContent = '长图背景色';
  const bgRow = document.createElement('div');
  bgRow.className = 'review-bg-row';
  const customColor = document.createElement('input');
  customColor.type = 'color';
  customColor.className = 'review-color-input';
  customColor.value = /^#[0-9a-f]{6}$/i.test(draft.background || '') ? draft.background : '#f4efe4';
  customColor.title = '自定义背景色';
  const setBackground = value => {
    draft.background = value;
    for (const button of bgRow.querySelectorAll('.review-bg-swatch')) {
      button.classList.toggle('is-active', button.dataset.value === value);
    }
    scheduleReviewSave();
  };
  for (const item of REVIEW_BACKGROUNDS) {
    const swatch = document.createElement('button');
    swatch.type = 'button';
    swatch.className = 'review-bg-swatch';
    swatch.dataset.value = item.id;
    swatch.style.background = item.value;
    swatch.title = item.name;
    swatch.classList.toggle('is-active', draft.background === item.id);
    swatch.addEventListener('click', () => setBackground(item.id));
    bgRow.append(swatch);
  }
  customColor.addEventListener('input', () => setBackground(customColor.value));
  bgRow.append(customColor);
  backgroundField.append(bgLabel, bgRow);

  const actions = document.createElement('div');
  actions.className = 'review-form-actions';
  const saveButton = document.createElement('button');
  saveButton.type = 'button';
  saveButton.className = 'btn btn-primary';
  saveButton.textContent = '保存';
  const imageButton = document.createElement('button');
  imageButton.type = 'button';
  imageButton.className = 'btn btn-quiet';
  imageButton.innerHTML = '<svg class="icon"><use href="#i-image"/></svg>生成分享长图';
  const deleteButton = document.createElement('button');
  deleteButton.type = 'button';
  deleteButton.className = 'btn btn-danger';
  deleteButton.textContent = '删除书评';
  const spacer = document.createElement('span');
  spacer.className = 'spacer';
  actions.append(saveButton, imageButton, spacer);
  if (book.orphan) {
    const orphan = document.createElement('span');
    orphan.className = 'review-save-state';
    orphan.textContent = '书籍已从书架移除';
    actions.append(orphan);
  }
  actions.append(deleteButton);

  form.append(titleField, bodyField, backgroundField, actions);
  editor.append(form);
  page.append(editor);
  body.append(page);

  const updateCount = () => {
    const len = bodyInput.value.length;
    charCount.textContent = `${len} 字`;
  };
  updateCount();

  const updateDraft = () => {
    draft.title = titleInput.value;
    draft.body = bodyInput.value;
    updateCount();
    scheduleReviewSave();
  };
  titleInput.addEventListener('input', updateDraft);
  bodyInput.addEventListener('input', updateDraft);
  insertHeading.addEventListener('click', () => {
    const start = bodyInput.selectionStart || 0;
    const end = bodyInput.selectionEnd || 0;
    const before = bodyInput.value.slice(0, start);
    const after = bodyInput.value.slice(end);
    const prefix = before && !before.endsWith('\n') ? '\n' : '';
    const insert = `${prefix}## `;
    bodyInput.value = before + insert + after;
    const cursor = before.length + insert.length;
    bodyInput.setSelectionRange(cursor, cursor);
    bodyInput.focus();
    updateDraft();
  });
  saveButton.addEventListener('click', async () => {
    const record = await saveReviewDraft();
    if (record) showToast('书评已保存');
  });
  imageButton.addEventListener('click', async () => {
    const record = await saveReviewDraft();
    if (!record) { showToast('请先填写标题或正文', { error: true }); return; }
    openReviewShare(record);
  });
  deleteButton.addEventListener('click', async () => {
    if (!state.reviewPersisted) {
      state.reviewsMode = 'list';
      els.reviewsNew.hidden = !state.reviewsBookId;
      renderReviewList();
      return;
    }
    const confirmed = await showModal({
      title: '删除这篇书评？',
      message: '删除后无法恢复。',
      actions: [{ label: '取消', value: false }, { label: '删除', value: true, kind: 'danger' }],
    });
    if (!confirmed) return;
    await deleteReview(draft.id);
    state.reviewDraft = null;
    await loadReviewData();
    state.reviewsMode = 'list';
    els.reviewsNew.hidden = !state.reviewsBookId;
    renderReviewList();
    refreshReviewCount();
    showToast('已删除书评');
  });
}

async function openReviewShare(review) {
  if (!review) return;
  state.reviewSaveChain = null;
  state.reviewDraft = { ...review };
  state.reviewsBookId = review.bookId;
  state.reviewsMode = 'share';
  els.reviewsOverlay.hidden = false;
  els.reviewsNew.hidden = true;
  els.reviewsHeading.textContent = '分享长图';
  await renderReviewShare(review);
}

async function renderReviewShare(review) {
  const body = els.reviewsBody;
  body.replaceChildren();
  const page = document.createElement('div');
  page.className = 'reviews-page';
  const share = document.createElement('div');
  share.className = 'review-share';
  const preview = document.createElement('div');
  preview.className = 'review-share-preview';
  const image = document.createElement('img');
  image.alt = '书评长图预览';
  image.hidden = true;
  const placeholder = document.createElement('div');
  placeholder.className = 'reviews-empty';
  placeholder.innerHTML = '<h3>正在排版…</h3><p>长图会在本机生成，不会上传。</p>';
  preview.append(image, placeholder);
  const side = document.createElement('aside');
  side.className = 'review-share-side';
  side.innerHTML = '<h3>分享长图</h3><p>选择背景色后会自动重新排版。长图左上角会带上书籍封面。</p>';
  const bgRow = document.createElement('div');
  bgRow.className = 'review-bg-row';
  const customColor = document.createElement('input');
  customColor.type = 'color';
  customColor.className = 'review-color-input';
  customColor.value = /^#[0-9a-f]{6}$/i.test(review.background || '') ? review.background : '#f4efe4';
  const setBackground = async value => {
    review.background = value;
    state.reviewDraft.background = value;
    for (const button of bgRow.querySelectorAll('.review-bg-swatch')) {
      button.classList.toggle('is-active', button.dataset.value === value);
    }
    const record = { ...review, background: value, updatedAt: Date.now() };
    await putReview(record);
    state.reviewDraft = { ...record };
    await loadReviewData();
    await renderShareImages(record, image, placeholder, infoEl, save);
  };
  for (const item of REVIEW_BACKGROUNDS) {
    const swatch = document.createElement('button');
    swatch.type = 'button';
    swatch.className = 'review-bg-swatch';
    swatch.dataset.value = item.id;
    swatch.style.background = item.value;
    swatch.title = item.name;
    swatch.classList.toggle('is-active', review.background === item.id);
    swatch.addEventListener('click', () => setBackground(item.id));
    bgRow.append(swatch);
  }
  customColor.addEventListener('input', () => setBackground(customColor.value));
  bgRow.append(customColor);
  const infoEl = document.createElement('div');
  infoEl.className = 'review-share-info';
  infoEl.textContent = '正在准备…';
  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'btn btn-primary';
  save.innerHTML = '<svg class="icon"><use href="#i-download"/></svg>保存图片';
  save.disabled = true;
  save.addEventListener('click', downloadReviewImages);
  const back = document.createElement('button');
  back.type = 'button';
  back.className = 'btn btn-quiet review-share-back';
  back.textContent = '返回编辑';
  back.addEventListener('click', () => openReviewEditor(review.bookId, review.id));
  side.append(bgRow, infoEl, save, back);
  share.append(preview, side);
  page.append(share);
  body.append(page);
  await renderShareImages(review, image, placeholder, infoEl, save);
}

async function renderShareImages(review, image, placeholder, infoEl, saveButton) {
  try {
    const book = getReviewBookInfo(review.bookId);
    const pages = await renderReviewImages(review, book);
    state.reviewImagePages = pages;
    if (!pages.length) throw new Error('没有生成图片');
    image.src = pages[0].dataUrl;
    image.hidden = false;
    placeholder.hidden = true;
    infoEl.textContent = pages.length > 1
      ? `内容较长，将拆分为 ${pages.length} 张图片；第一张含封面。`
      : `长图尺寸：${pages[0].width} × ${pages[0].height} px`;
    if (saveButton) saveButton.disabled = false;
  } catch (err) {
    console.error(err);
    placeholder.innerHTML = '<h3>长图生成失败</h3><p>请检查正文内容后重试。</p>';
    if (infoEl) infoEl.textContent = '生成失败';
  }
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function safeFilename(value) {
  return String(value || '书评').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
}

async function downloadReviewImages() {
  const pages = state.reviewImagePages;
  if (!pages.length) return;
  const review = state.reviewDraft;
  const book = getReviewBookInfo(review.bookId);
  const date = reviewDateLabel(review.createdAt);
  pages.forEach((page, index) => {
    const suffix = pages.length > 1 ? `-${index + 1}` : '';
    const filename = `《${safeFilename(book.title)}》-${safeFilename(review.title)}-${date}${suffix}.png`;
    setTimeout(() => downloadBlob(page.blob, filename), index * 180);
  });
  showToast(pages.length > 1 ? `已开始保存 ${pages.length} 张长图` : '已开始保存长图');
}

async function ensurePdfCover(reader, book) {
  if (book.cover || !reader?.renderCover) return;
  try {
    const cover = await reader.renderCover(600, 900);
    if (!cover) return;
    const updated = await patchBook(book.id, { cover, coverSource: 'pdf-first-page' });
    if (!updated) return;
    if (state.current?.id === book.id) state.current = updated;
    const index = state.books.findIndex(item => item.id === book.id);
    if (index >= 0) state.books[index] = { ...state.books[index], ...updated };
    if (await countReviewsForBook(book.id)) await saveReviewBookSnapshot(updated);
  } catch (err) {
    console.warn('PDF 封面生成失败', err);
  }
}

async function maybePromptReview(book) {
  if (!book || (book.progress || 0) < 0.98 || book.reviewPromptedAt) return;
  if (state.reviewPromptBookId === book.id || !els.modal.hidden || !els.reviewsOverlay.hidden) return;
  state.reviewPromptBookId = book.id;
  const updated = await patchBook(book.id, { finishedAt: Date.now(), reviewPromptedAt: Date.now() });
  if (updated) {
    if (state.current?.id === book.id) state.current = updated;
    const index = state.books.findIndex(item => item.id === book.id);
    if (index >= 0) state.books[index] = { ...state.books[index], ...updated };
  }
  const choice = await showModal({
    title: '读完了',
    message: '“掩卷味方深，岂问忘与忆？”\n\n要为此书写一篇书评吗？',
    actions: [
      { label: '稍后', value: null },
      { label: '写书评', value: 'write', kind: 'primary' },
    ],
  });
  state.reviewPromptBookId = null;
  if (choice === 'write') openReviewEditor(book.id);
}

/* --------------------------------------------------------------- init */
async function init() {
  applySettingsUI();
  try { await openDB(); } catch (err) { console.warn('IndexedDB 不可用', err); }
  try { state.books = await listBooks(); } catch (err) { console.error(err); }
  renderLibrary();
  document.addEventListener('keydown', handleKeydown);
  window.addEventListener('pagehide', () => saveCurrent(true));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveCurrent(true);
  });
  document.addEventListener('fullscreenchange', () => {
    const btn = $('#fullscreen-btn');
    btn.title = document.fullscreenElement ? '退出全屏 (F)' : '全屏 (F)';
  });
}

init().finally(() => {
  window.moyueDesktop?.ready?.();
});



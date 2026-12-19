const DB_NAME = 'moyue-reader';
const DB_VERSION = 1;
const ANNOTATION_DB_NAME = 'moyue-annotations';
const ANNOTATION_DB_VERSION = 1;
const REVIEW_DB_NAME = 'moyue-reviews';
const REVIEW_DB_VERSION = 1;

const DEFAULT_SETTINGS = {
  theme: 'sepia',
  flow: 'paginated',
  font: 'serif',
  fontSize: 19,
  lineHeight: 1.75,
  margin: 56,
  columns: 1,
  justify: true,
  wheelTurn: true,
};

const FORMAT_LABEL = { epub: 'EPUB', mobi: 'MOBI', pdf: 'PDF' };
const MOBI_EXT = /\.(mobi|azw|azw3|prc)$/i;

let dbPromise;
export const openDB = () => dbPromise ??= new Promise((resolve, reject) => {
  const req = indexedDB.open(DB_NAME, DB_VERSION);
  req.onupgradeneeded = () => {
    const db = req.result;
    if (!db.objectStoreNames.contains('books')) {
      const books = db.createObjectStore('books', { keyPath: 'id' });
      books.createIndex('lastReadAt', 'lastReadAt');
      books.createIndex('addedAt', 'addedAt');
    }
    if (!db.objectStoreNames.contains('handles')) db.createObjectStore('handles', { keyPath: 'id' });
  };
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

// Annotations live in their own database so that the shelf database stays
// compatible with the original reader (both versions can share it).
let annotationDbPromise;
const openAnnotationDB = () => annotationDbPromise ??= new Promise((resolve, reject) => {
  const req = indexedDB.open(ANNOTATION_DB_NAME, ANNOTATION_DB_VERSION);
  req.onupgradeneeded = () => {
    const db = req.result;
    if (!db.objectStoreNames.contains('annotations')) {
      const annotations = db.createObjectStore('annotations', { keyPath: 'id' });
      annotations.createIndex('bookId', 'bookId');
      annotations.createIndex('createdAt', 'createdAt');
    }
  };
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

// Reviews live in a third database. This keeps the shelf and annotation
// databases at their existing versions, so upgrading does not touch user data.
let reviewDbPromise;
const openReviewDB = () => reviewDbPromise ??= new Promise((resolve, reject) => {
  const req = indexedDB.open(REVIEW_DB_NAME, REVIEW_DB_VERSION);
  req.onupgradeneeded = () => {
    const db = req.result;
    if (!db.objectStoreNames.contains('reviews')) {
      const reviews = db.createObjectStore('reviews', { keyPath: 'id' });
      reviews.createIndex('bookId', 'bookId');
      reviews.createIndex('updatedAt', 'updatedAt');
    }
    if (!db.objectStoreNames.contains('reviewBooks')) {
      db.createObjectStore('reviewBooks', { keyPath: 'bookId' });
    }
  };
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

const txDone = tx => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
});

export async function listBooks() {
  const db = await openDB();
  const tx = db.transaction('books', 'readonly');
  const req = tx.objectStore('books').getAll();
  const books = await new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  await txDone(tx);
  return books.sort((a, b) => (b.lastReadAt || b.addedAt || 0) - (a.lastReadAt || a.addedAt || 0));
}

export async function getBook(id) {
  const db = await openDB();
  const tx = db.transaction('books', 'readonly');
  const req = tx.objectStore('books').get(id);
  return await new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function putBook(book) {
  const db = await openDB();
  const tx = db.transaction('books', 'readwrite');
  tx.objectStore('books').put(book);
  await txDone(tx);
  return book;
}

export async function patchBook(id, patch) {
  const book = await getBook(id);
  if (!book) return null;
  const next = { ...book, ...patch };
  await putBook(next);
  return next;
}

export async function deleteBook(id) {
  const db = await openDB();
  const tx = db.transaction(['books', 'handles'], 'readwrite');
  tx.objectStore('books').delete(id);
  tx.objectStore('handles').delete(id);
  await txDone(tx);
  await deleteAnnotationsForBook(id);
}

/* --------------------------------------------------------- annotations */
export async function listAnnotations(bookId) {
  const db = await openAnnotationDB();
  const tx = db.transaction('annotations', 'readonly');
  const req = tx.objectStore('annotations').index('bookId').getAll(bookId);
  const rows = await new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  await txDone(tx);
  return rows.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}

export async function putAnnotation(annotation) {
  const db = await openAnnotationDB();
  const tx = db.transaction('annotations', 'readwrite');
  tx.objectStore('annotations').put(annotation);
  await txDone(tx);
  return annotation;
}

export async function deleteAnnotation(id) {
  const db = await openAnnotationDB();
  const tx = db.transaction('annotations', 'readwrite');
  tx.objectStore('annotations').delete(id);
  await txDone(tx);
}

export async function deleteAnnotationsForBook(bookId) {
  const db = await openAnnotationDB();
  const tx = db.transaction('annotations', 'readwrite');
  const store = tx.objectStore('annotations');
  const keysReq = store.index('bookId').getAllKeys(bookId);
  keysReq.onsuccess = () => {
    for (const key of keysReq.result) store.delete(key);
  };
  await txDone(tx);
}

export async function saveHandle(id, handle) {
  if (!handle) return;
  try {
    const db = await openDB();
    const tx = db.transaction('handles', 'readwrite');
    tx.objectStore('handles').put({ id, handle });
    await txDone(tx);
  } catch {
    // File System Access handles are not structured-cloneable everywhere.
  }
}

export async function getHandle(id) {
  try {
    const db = await openDB();
    const tx = db.transaction('handles', 'readonly');
    const req = tx.objectStore('handles').get(id);
    const row = await new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return row?.handle ?? null;
  } catch {
    return null;
  }
}

export function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem('moyue-settings') || '{}');
    return { ...DEFAULT_SETTINGS, ...saved };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings) {
  try { localStorage.setItem('moyue-settings', JSON.stringify(settings)); } catch { /* ignore */ }
}

export const defaultSettings = () => ({ ...DEFAULT_SETTINGS });

export async function loadFile(book) {
  const handle = await getHandle(book.id);
  if (handle) {
    try {
      const opts = { mode: 'read' };
      let state = await handle.queryPermission?.(opts);
      if (state !== 'granted') state = await handle.requestPermission?.(opts);
      if (!state || state === 'granted') {
        const file = await handle.getFile();
        if (file) return { file, handle };
      }
    } catch {
      // fall through to re-selection
    }
  }
  return { file: null, handle };
}

const decodeText = (bytes, encoding) => new TextDecoder(
  encoding === 65001 ? 'utf-8' : 'windows-1252').decode(bytes);

const cleanTitle = raw => {
  let title = (raw || '').replace(/\.[a-z0-9]{2,6}$/i, '');
  title = title
    .replace(/\s*\((?:z-library|1lib|z-lib|libgen)[^)]*\)/gi, '')
    .replace(/\s*\[(?:z-library|1lib|z-lib|libgen)[^\]]*\]/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return title || raw || '未命名书籍';
};

const decodeEntities = text => {
  if (!text) return '';
  const el = document.createElement('textarea');
  el.innerHTML = text;
  return el.value;
};

function sniffImageType(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  return 'image/jpeg';
}

async function imageBlobToDataURL(blob) {
  if (!blob) return null;
  try {
    const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
    const type = sniffImageType(head);
    const typed = blob.type && blob.type.startsWith('image/') ? blob : new Blob([blob], { type });
    let source;
    let width;
    let height;
    if (typed.type === 'image/svg+xml') {
      const url = URL.createObjectURL(typed);
      source = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = url;
      });
      try { URL.revokeObjectURL(url); } catch { /* ignore */ }
      width = source.naturalWidth || 600;
      height = source.naturalHeight || 900;
    } else {
      source = await createImageBitmap(typed);
      width = source.width;
      height = source.height;
    }
    const maxW = 360;
    const maxH = 540;
    const scale = Math.min(1, maxW / width, maxH / height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#f4efe4';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    source.close?.();
    return canvas.toDataURL('image/jpeg', 0.84);
  } catch (err) {
    console.warn('cover conversion failed', err);
    return null;
  }
}

async function readMobiMeta(file) {
  const head = new DataView(await file.slice(0, 78).arrayBuffer());
  const numRecords = head.getUint16(76);
  if (numRecords < 2) throw new Error('MOBI 文件损坏：记录表为空');
  const tableBuf = await file.slice(78, 78 + numRecords * 8).arrayBuffer();
  const table = new DataView(tableBuf);
  const recordOffset = index => table.getUint32(index * 8);
  const recordStart = recordOffset(0);
  const recordEnd = numRecords > 1 ? recordOffset(1) : file.size;
  const r0 = new Uint8Array(await file.slice(recordStart, recordEnd).arrayBuffer());
  const u16 = offset => (r0[offset] << 8) | r0[offset + 1];
  const u32 = offset => ((r0[offset] << 24) | (r0[offset + 1] << 16)
    | (r0[offset + 2] << 8) | r0[offset + 3]) >>> 0;
  if (String.fromCharCode(...r0.subarray(16, 20)) !== 'MOBI') throw new Error('不是有效的 MOBI 文件');
  const encoding = u32(28);
  const titleLength = u32(88);
  const titleOffset = u32(84);
  let title = titleLength ? decodeText(r0.subarray(titleOffset, titleOffset + titleLength), encoding) : '';
  const resourceStart = u32(108);
  const mobiLength = u32(20);
  const exthStart = 16 + mobiLength;
  let author = '';
  let coverOffset = null;
  if (String.fromCharCode(...r0.subarray(exthStart, exthStart + 4)) === 'EXTH') {
    const count = u32(exthStart + 8);
    let pos = exthStart + 12;
    for (let i = 0; i < count && pos + 8 <= r0.length; i++) {
      const type = u32(pos);
      const len = u32(pos + 4);
      if (len < 8) break;
      const data = r0.subarray(pos + 8, pos + len);
      if (type === 100) author = decodeText(data, encoding);
      else if (type === 503) title = decodeText(data, encoding);
      else if (type === 201 && data.length >= 4) {
        coverOffset = ((data[0] << 24) | (data[1] << 16) | (data[2] << 8) | data[3]) >>> 0;
      }
      pos += len;
    }
  }
  title = decodeEntities(title);
  author = decodeEntities(author);
  let cover = null;
  if (coverOffset != null && coverOffset !== 0xffffffff && resourceStart !== 0xffffffff) {
    const idx = resourceStart + coverOffset;
    if (idx > 0 && idx < numRecords) {
      const start = recordOffset(idx);
      const end = idx + 1 < numRecords ? recordOffset(idx + 1) : file.size;
      const data = await file.slice(start, end).arrayBuffer();
      cover = new Blob([data]);
    }
  }
  return { title, author, cover };
}

function formatFromFile(file, head) {
  const name = (file.name || '').toLowerCase();
  if (name.endsWith('.pdf') || file.type === 'application/pdf') return 'pdf';
  if (name.endsWith('.epub') || file.type === 'application/epub+zip') return 'epub';
  if (MOBI_EXT.test(name) || file.type === 'application/x-mobipocket-ebook') return 'mobi';
  const text = String.fromCharCode(...head);
  if (text.startsWith('%PDF')) return 'pdf';
  if (head[0] === 0x50 && head[1] === 0x4b) return 'epub';
  if (text.includes('BOOKMOBI')) return 'mobi';
  return null;
}

async function hashId(input) {
  try {
    const data = new TextEncoder().encode(input);
    const digest = await crypto.subtle.digest('SHA-1', data);
    return [...new Uint8Array(digest)].slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join('');
  } catch {
    let hash = 0;
    for (let i = 0; i < input.length; i++) hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
    return hash.toString(16).padStart(8, '0');
  }
}

export async function extractBook(file, handle = null) {
  if (!file) throw new Error('没有文件');
  const head = new Uint8Array(await file.slice(0, 68).arrayBuffer());
  const format = formatFromFile(file, head);
  if (!format) throw new Error(`暂不支持这种文件：${file.name}`);
  const id = await hashId(`${file.name}|${file.size}|${file.lastModified}`);
  let title = '';
  let author = '';
  let cover = null;
  let layout = 'reflowable';
  let sections = 0;

  if (format === 'pdf') {
    title = cleanTitle(file.name);
  } else if (format === 'mobi') {
    const meta = await readMobiMeta(file);
    title = meta.title || cleanTitle(file.name);
    author = meta.author || '';
    cover = await imageBlobToDataURL(meta.cover);
  } else {
    const { makeBook } = await import('../vendor/foliate-js/view.js');
    const book = await makeBook(file);
    const rawTitle = book.metadata?.title;
    title = cleanTitle(typeof rawTitle === 'string' ? rawTitle
      : rawTitle ? Object.values(rawTitle)[0] : file.name);
    const rawAuthor = book.metadata?.author;
    author = Array.isArray(rawAuthor) ? rawAuthor.map(a => typeof a === 'string' ? a : Object.values(a || {})[0]).filter(Boolean).join(' / ')
      : (typeof rawAuthor === 'string' ? rawAuthor : rawAuthor ? Object.values(rawAuthor)[0] : '') || '';
    layout = book.rendition?.layout === 'pre-paginated' ? 'fixed' : 'reflowable';
    sections = book.sections?.length || 0;
    try { cover = await imageBlobToDataURL(await book.getCover?.()); } catch { cover = null; }
  }

  const now = Date.now();
  const existing = await getBook(id);
  const book = {
    id,
    name: file.name,
    size: file.size,
    lastModified: file.lastModified,
    format,
    formatLabel: FORMAT_LABEL[format],
    title: title || cleanTitle(file.name),
    author,
    cover,
    layout,
    sections,
    addedAt: existing?.addedAt || now,
    lastReadAt: existing?.lastReadAt || 0,
    progress: existing?.progress || 0,
    position: existing?.position || null,
    chapter: existing?.chapter || '',
  };
  await putBook(book);
  if (handle) await saveHandle(id, handle);
  return book;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
  if (mb >= 100) return `${mb.toFixed(0)} MB`;
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export { FORMAT_LABEL };

/* -------------------------------------------------------------- reviews */
export async function listReviews(bookId = null) {
  const db = await openReviewDB();
  const tx = db.transaction('reviews', 'readonly');
  const store = tx.objectStore('reviews');
  const req = bookId ? store.index('bookId').getAll(bookId) : store.getAll();
  const rows = await new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  await txDone(tx);
  return rows.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
}

export async function getReview(id) {
  const db = await openReviewDB();
  const tx = db.transaction('reviews', 'readonly');
  const req = tx.objectStore('reviews').get(id);
  return await new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function putReview(review) {
  const db = await openReviewDB();
  const tx = db.transaction('reviews', 'readwrite');
  tx.objectStore('reviews').put(review);
  await txDone(tx);
  return review;
}

export async function countReviewsForBook(bookId) {
  const rows = await listReviews(bookId);
  return rows.length;
}

export async function deleteReview(id) {
  const review = await getReview(id);
  if (!review) return;
  const db = await openReviewDB();
  const tx = db.transaction('reviews', 'readwrite');
  tx.objectStore('reviews').delete(id);
  await txDone(tx);
  const remaining = await countReviewsForBook(review.bookId);
  if (remaining === 0) await deleteReviewBook(review.bookId);
}

export async function deleteReviewsForBook(bookId) {
  const db = await openReviewDB();
  const tx = db.transaction('reviews', 'readwrite');
  const store = tx.objectStore('reviews');
  const keysReq = store.index('bookId').getAllKeys(bookId);
  keysReq.onsuccess = () => {
    for (const key of keysReq.result) store.delete(key);
  };
  await txDone(tx);
  await deleteReviewBook(bookId);
}

export async function saveReviewBookSnapshot(book) {
  if (!book?.id) return null;
  const existing = await getReviewBook(book.id);
  const cover = book.cover || existing?.cover || null;
  const snapshot = {
    bookId: book.id,
    title: book.title || '',
    author: book.author || '',
    format: book.format || '',
    formatLabel: book.formatLabel || FORMAT_LABEL[book.format] || '',
    cover,
    coverSource: book.coverSource || existing?.coverSource || (cover ? 'book-cover' : 'fallback'),
    updatedAt: Date.now(),
  };
  const db = await openReviewDB();
  const tx = db.transaction('reviewBooks', 'readwrite');
  tx.objectStore('reviewBooks').put(snapshot);
  await txDone(tx);
  return snapshot;
}

export async function getReviewBook(bookId) {
  const db = await openReviewDB();
  const tx = db.transaction('reviewBooks', 'readonly');
  const req = tx.objectStore('reviewBooks').get(bookId);
  return await new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function listReviewBooks() {
  const db = await openReviewDB();
  const tx = db.transaction('reviewBooks', 'readonly');
  const req = tx.objectStore('reviewBooks').getAll();
  const rows = await new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  await txDone(tx);
  return rows;
}

export async function deleteReviewBook(bookId) {
  const db = await openReviewDB();
  const tx = db.transaction('reviewBooks', 'readwrite');
  tx.objectStore('reviewBooks').delete(bookId);
  await txDone(tx);
}

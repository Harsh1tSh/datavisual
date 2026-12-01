// IndexedDB persistence: one record per project. Falls back to memory if IDB is blocked
// (private windows), and says so, so nobody loses work silently.

const DB = 'datavisual';
const STORE = 'projects';
let dbp = null;
let memory = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve) => {
    let req;
    try { req = indexedDB.open(DB, 1); } catch { resolve(null); return; }
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
  return dbp;
}

const tx = async (mode, fn) => {
  const db = await open();
  if (!db) { memory ||= new Map(); return fn(null); }
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const out = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(out?.result ?? out);
    t.onerror = () => reject(t.error);
  });
};

export async function persistent() { return !!(await open()); }

export async function listProjects() {
  const db = await open();
  if (!db) return [...(memory || new Map()).values()];
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE).objectStore(STORE).getAll();
    req.onsuccess = () => resolve(req.result.sort((a, b) => String(b?.updatedAt ?? '').localeCompare(String(a?.updatedAt ?? ''))));
    req.onerror = () => reject(req.error);
  });
}

export async function getProject(id) {
  const db = await open();
  if (!db) return memory?.get(id) || null;
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE).objectStore(STORE).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export function putProject(p) {
  return tx('readwrite', (s) => (s ? s.put(JSON.parse(JSON.stringify(p))) : memory.set(p.id, JSON.parse(JSON.stringify(p)))));
}

/**
 * Save p only if the stored copy is still the revision this tab loaded (`baseRev`), in one
 * transaction so two tabs can't both pass the check. Resolves to the new revision, or to
 * { stale: storedRev } when another tab saved a newer copy first (nothing is written).
 */
export async function putProjectIfCurrent(p, baseRev) {
  const write = (stored) => {
    const cur = stored?.rev || 0;
    if (stored && cur > baseRev) return { stale: cur };
    p.rev = cur + 1;
    return { rev: p.rev, copy: JSON.parse(JSON.stringify(p)) };
  };
  const db = await open();
  if (!db) {
    memory ||= new Map();
    const r = write(memory.get(p.id));
    if (r.copy) memory.set(p.id, r.copy);
    return r.stale ? { stale: r.stale } : r.rev;
  }
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, 'readwrite');
    const st = t.objectStore(STORE);
    let out;
    const req = st.get(p.id);
    req.onsuccess = () => {
      const r = write(req.result);
      if (r.copy) st.put(r.copy);
      out = r.stale ? { stale: r.stale } : r.rev;
    };
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export function deleteProject(id) {
  return tx('readwrite', (s) => (s ? s.delete(id) : memory.delete(id)));
}

/** Ask the browser not to evict our data under storage pressure (best effort). */
export async function askPersist() {
  try { if (navigator.storage?.persist) await navigator.storage.persist(); } catch { /* optional */ }
}

const DB_NAME = 'edit_easygame_media_db';
const STORE_NAME = 'media_blobs';
const DB_VERSION = 1;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
}

export const MAX_IDB_BLOB_BYTES = 120 * 1024 * 1024; // 120 MB safe mobile browser limit

let persistRequest: Promise<boolean> | null = null;

/**
 * Ask the browser to keep this site's storage (imported media) instead of evicting it when the
 * device runs low on space. Chrome on Android grants or denies this silently (no prompt), so it
 * is requested once per session, after media is first saved. Resolves true when storage is
 * persistent; never throws.
 */
export function requestPersistentStorage(): Promise<boolean> {
  if (persistRequest) return persistRequest;
  persistRequest = (async () => {
    try {
      const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined;
      if (!storage || typeof storage.persist !== 'function') return false;
      if (typeof storage.persisted === 'function' && (await storage.persisted())) return true;
      return await storage.persist();
    } catch {
      return false;
    }
  })();
  return persistRequest;
}

export interface SaveMediaResult {
  persisted: boolean;
  reason?: 'too_large' | 'storage_error';
}

export async function saveMediaBlob(mediaId: string, blob: Blob): Promise<SaveMediaResult> {
  if (blob.size > MAX_IDB_BLOB_BYTES) {
    return { persisted: false, reason: 'too_large' };
  }
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(blob, mediaId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
    db.close();
    void requestPersistentStorage();
    return { persisted: true };
  } catch {
    // Graceful fallback if IndexedDB is blocked or quota exceeded on mobile
    return { persisted: false, reason: 'storage_error' };
  }
}

export async function loadMediaBlob(mediaId: string): Promise<Blob | null> {
  try {
    const db = await openDb();
    const result = await new Promise<Blob | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(mediaId);
      req.onsuccess = () => resolve((req.result as Blob) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return result;
  } catch {
    return null;
  }
}

export async function deleteMediaBlob(mediaId: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(mediaId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore cleanup errors
  }
}

export const LINKED_FILE_INFO_STORAGE_KEY = 'budget_linked_datafile_info_v1';
export const FULL_DATA_SNAPSHOT_STORAGE_KEY = 'budget_full_user_data_snapshot_v1';
export const PERSISTENT_IDB_NAME = 'BudgetAppPersistentDB';
export const PERSISTENT_IDB_STORE = 'app_state';

/** Salva un valore in IndexedDB. Risolve `true` solo se la scrittura è andata a buon fine. */
export function saveToPersistentIdb(key: string, value: any): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      if (typeof window === 'undefined' || !window.indexedDB) {
        resolve(false);
        return;
      }
      const req = window.indexedDB.open(PERSISTENT_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(PERSISTENT_IDB_STORE)) {
          db.createObjectStore(PERSISTENT_IDB_STORE);
        }
      };
      req.onsuccess = () => {
        try {
          const db = req.result;
          const tx = db.transaction(PERSISTENT_IDB_STORE, 'readwrite');
          tx.objectStore(PERSISTENT_IDB_STORE).put(value, key);
          tx.oncomplete = () => {
            db.close();
            resolve(true);
          };
          tx.onerror = () => {
            db.close();
            resolve(false);
          };
          tx.onabort = () => {
            db.close();
            resolve(false);
          };
        } catch {
          resolve(false);
        }
      };
      req.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export function loadFromPersistentIdb<T>(key: string): Promise<T | null> {
  return new Promise((resolve) => {
    try {
      if (typeof window === 'undefined' || !window.indexedDB) {
        resolve(null);
        return;
      }
      const req = window.indexedDB.open(PERSISTENT_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(PERSISTENT_IDB_STORE)) {
          db.createObjectStore(PERSISTENT_IDB_STORE);
        }
      };
      req.onsuccess = () => {
        try {
          const db = req.result;
          const tx = db.transaction(PERSISTENT_IDB_STORE, 'readonly');
          const getReq = tx.objectStore(PERSISTENT_IDB_STORE).get(key);
          getReq.onsuccess = () => {
            const res = getReq.result !== undefined ? (getReq.result as T) : null;
            db.close();
            resolve(res);
          };
          getReq.onerror = () => {
            db.close();
            resolve(null);
          };
        } catch {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

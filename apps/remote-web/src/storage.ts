import type { Device } from "./platform.ts";

function result<T>(req: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function complete(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}
export async function openStore() {
  const req = indexedDB.open("oc-host", 2);
  req.onupgradeneeded = () => {
    for (const name of ["devices", "records"])
      if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name);
  };
  const db = await result(req);
  db.onversionchange = () => db.close();
  let valid = true;
  return {
    async get<T>(key: string, store = "records"): Promise<T | undefined> {
      return result(db.transaction(store).objectStore(store).get(key));
    },
    put(key: string, value: unknown, store = "records") {
      if (!valid) return Promise.resolve();
      const tx = db.transaction(store, "readwrite");
      const object = tx.objectStore(store);
      if (value === undefined) object.delete(key);
      else object.put(value, key);
      return complete(tx);
    },
    async clear(device?: Device, forget = false) {
      valid = !forget;
      const tx = db.transaction(["devices", "records"], "readwrite");
      tx.objectStore("records").clear();
      const keys = tx.objectStore("devices");
      if (forget || device) keys.clear();
      if (device) keys.put(device, "current");
      await complete(tx);
    },
    stop() {
      valid = false;
      db.close();
    },
  };
}
export type Storage = Awaited<ReturnType<typeof openStore>>;

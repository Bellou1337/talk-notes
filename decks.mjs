let db;
function database() {
  if (!db) db = new Promise((resolve, reject) => {
    const request = indexedDB.open('talk-notes-files',1);
    request.onupgradeneeded = () => request.result.createObjectStore('presentations');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return db;
}

export async function savedDeck(id, value) {
  const connection = await database();
  return new Promise((resolve, reject) => {
    const tx = connection.transaction('presentations',value === undefined ? 'readonly' : 'readwrite');
    const store = tx.objectStore('presentations');
    const request = value === undefined ? store.get(id) : value === null ? store.delete(id) : store.put(value, id);
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error);
  });
}

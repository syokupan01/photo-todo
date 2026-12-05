// IndexedDB の薄いラッパー。データはこの端末の中だけに保存され、外部には送らない。
const DB_NAME = 'photo-todo';
const DB_VERSION = 2; // 2: 完了の履歴（history）を追加
export const STORES = ['cards', 'items', 'rules', 'photos', 'meta', 'history'];

let dbPromise;

// iPhoneでは、アプリをしばらく裏に回すと保存先との接続が切れたままになることがある。
// 切れたら覚えている接続を捨てて、次の操作でつなぎ直す。
function forget(db) {
  if (db) { try { db.close(); } catch { /* すでに閉じている */ } }
  dbPromise = null;
}

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const s of STORES) {
          if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onclose = () => { if (dbPromise) forget(null); };
        db.onversionchange = () => forget(db);
        resolve(db);
      };
      req.onerror = () => { dbPromise = null; reject(req.error); };
      req.onblocked = () => { dbPromise = null; reject(new Error('ほかの画面がデータを使用中です。アプリを開き直してください')); };
    });
  }
  return dbPromise;
}

// 1回の読み書き。接続が切れていて失敗したときは、つなぎ直して1回だけやり直す
async function run(storeNames, mode, fn, retry = true) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(storeNames, mode); // 接続が切れているとここで失敗する
      const out = fn(t);
      t.oncomplete = () => resolve(out && 'result' in out ? out.result : undefined);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('保存が取り消されました'));
    });
  } catch (err) {
    // 中身の問題（重複など）ではなく、接続の問題ならやり直す
    const connection = ['InvalidStateError', 'UnknownError', 'AbortError', 'TransactionInactiveError'].includes(err?.name) || !err;
    if (!retry || !connection) throw err;
    forget(db);
    return run(storeNames, mode, fn, false);
  }
}

const tx = (store, mode, fn) => run(store, mode, (t) => fn(t.objectStore(store)));

export const getAll = (store) => tx(store, 'readonly', (s) => s.getAll());
export const get = (store, id) => tx(store, 'readonly', (s) => s.get(id));
export const put = (store, obj) => tx(store, 'readwrite', (s) => s.put(obj));
export const del = (store, id) => tx(store, 'readwrite', (s) => s.delete(id));

// 複数ストアをまとめて書き換える（復元用）。途中で失敗したら全体が取り消される。
export const replaceAll = (data) => run(STORES, 'readwrite', (t) => {
  for (const name of STORES) {
    const s = t.objectStore(name);
    s.clear();
    for (const obj of data[name] || []) s.put(obj);
  }
});

// アプリが前に出てきたとき、接続が生きているか軽く確かめる（切れていればつなぎ直す）
export const check = () => get('meta', 'seeded').catch(() => {});

/* ============================================================================
   FIPL Board - standalone runtime
   ----------------------------------------------------------------------------
   The board was written as a Claude artifact: it asks the host page for
   capabilities with window.claude.use("db" | "user" | "downloads" | "assets").
   This file supplies those capabilities in the browser itself, so the whole
   app runs with no server:

     db        a small document store on localStorage (collections + docs,
               live snapshots, add/update/set/delete)
     user      a single local operator, owner of the store
     downloads files saved straight from the page
     assets    photos kept in IndexedDB, served as object URLs
     sample    not provided, so the optional AI features stay hidden

   Everything lives on the device. To share a register across people, open the
   board on one machine or swap this file for a hosted backend.
   ========================================================================== */
(function () {
  "use strict";

  var DB_KEY = "fipl-local-db-v1";
  var USER_KEY = "fipl-local-user";
  var NAME_KEY = "fipl-local-name";

  /* ---------------------------------------------------------------- identity */
  function randomId(n) {
    var out = "", chars = "abcdefghijklmnopqrstuvwxyz0123456789";
    for (var i = 0; i < n; i++) out += chars.charAt(Math.floor(Math.random() * chars.length));
    return out;
  }
  var userId = localStorage.getItem(USER_KEY);
  if (!userId) {
    userId = "u_" + randomId(10);
    try { localStorage.setItem(USER_KEY, userId); } catch (e) {}
  }

  /* ------------------------------------------------------------------- store */
  function blank() { return { c: {}, rev: 0 }; }

  function readStore() {
    try {
      var raw = localStorage.getItem(DB_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && parsed.c) return parsed;
      }
    } catch (e) {}
    return blank();
  }

  var data = readStore();
  var listeners = {};          // collection -> [fn]

  function table(name) {
    if (!data.c[name]) data.c[name] = {};
    return data.c[name];
  }

  function persist() {
    data.rev = (data.rev || 0) + 1;
    try {
      localStorage.setItem(DB_KEY, JSON.stringify(data));
    } catch (err) {
      var quota = {
        code: "quota_exceeded",
        message: "The board's local storage is full. Delete old photos or sample permits."
      };
      throw quota;
    }
  }

  // Re-emit every open collection after a write. The app keeps a local copy of
  // the permit list while seeding samples, so this keeps the view in step with
  // what is actually stored.
  function settle() {
    notifyAll();
  }

  function snapshotOf(name) {
    var rows = table(name), ids = Object.keys(rows);
    return ids.map(function (id) {
      var value = rows[id];
      return { id: id, data: function () { return value; } };
    });
  }

  function sortDocs(docs, order) {
    if (!order) return docs;
    var f = order.f, dir = order.d === "desc" ? -1 : 1;
    return docs.sort(function (a, b) {
      var av = a.data()[f], bv = b.data()[f];
      if (av === bv) return 0;
      if (av === undefined || av === null) return 1;
      if (bv === undefined || bv === null) return -1;
      return (av < bv ? -1 : 1) * dir;
    });
  }

  function emit(name, cb, order) {
    var docs = sortDocs(snapshotOf(name), order);
    if (name !== "photos") { cb({ docs: docs }); return; }
    // photos: resolve stored images to fresh object URLs before handing them out
    Promise.all(docs.map(function (d) {
      var doc = d.data();
      if (!doc.assetId) return null;
      return assetURL(doc.assetId).then(function (url) {
        if (url) doc.url = url;
      }).catch(function () {});
    })).then(function () { cb({ docs: docs }); });
  }

  function notify(name) {
    var subs = listeners[name];
    if (!subs || !subs.length) return;
    subs.slice().forEach(function (sub) { emit(name, sub.cb, sub.order); });
  }

  function notifyAll() {
    Object.keys(listeners).forEach(notify);
  }

  function subscribe(name, cb, order) {
    (listeners[name] = listeners[name] || []).push({ cb: cb, order: order });
    return function unsubscribe() {
      listeners[name] = (listeners[name] || []).filter(function (s) { return s.cb !== cb; });
    };
  }

  function makeQuery(name, order) {
    return {
      orderBy: function (field, dir) { return makeQuery(name, { f: field, d: dir }); },
      onSnapshot: function (cb) {
        emit(name, cb, order);
        return subscribe(name, cb, order);
      },
      add: function (obj) { return add(name, obj); }
    };
  }

  function add(name, obj) {
    var rows = table(name), id = "d_" + randomId(12);
    rows[id] = Object.assign({}, obj);
    persist();
    settle();
    return Promise.resolve({ id: id });
  }

  function docRef(path) {
    var cut = path.indexOf("/");
    var name = cut < 0 ? path : path.slice(0, cut);
    var id = cut < 0 ? "" : path.slice(cut + 1);
    return {
      id: id,
      set: function (obj) {
        table(name)[id] = Object.assign({}, obj);
        persist();
        settle();
        return Promise.resolve();
      },
      update: function (patch) {
        var rows = table(name), cur = rows[id] || { id: id };
        Object.keys(patch || {}).forEach(function (k) {
          if (patch[k] !== undefined) cur[k] = patch[k];
        });
        rows[id] = cur;
        persist();
        settle();
        return Promise.resolve();
      },
      delete: function () {
        delete table(name)[id];
        persist();
        settle();
        return Promise.resolve();
      },
      onSnapshot: function (cb) {
        var fire = function () {
          var rows = table(name);
          cb(rows[id] ? { exists: true, id: id, data: function () { return rows[id]; } }
                      : { exists: false, id: id, data: function () { return {}; } });
        };
        fire();
        var sub = subscribe(name, fire);
        return sub;
      }
    };
  }

  var db = {
    collection: function (name) { return makeQuery(name); },
    doc: function (path) { return docRef(path); }
  };

  /* -------------------------------------------------------------------- user */
  var user = {
    id: function () { return Promise.resolve(userId); },
    isOwner: function () { return Promise.resolve(true); },
    canEdit: function () { return Promise.resolve(true); },
    can: function () { return Promise.resolve(true); },
    profiles: function (ids) {
      var out = {};
      (ids || []).forEach(function (id) {
        var localName = id === userId ? (localStorage.getItem(NAME_KEY) || "You") : "";
        out[id] = { name: localName || "Team member", isMe: id === userId };
      });
      return Promise.resolve(out);
    }
  };

  /* --------------------------------------------------------------- downloads */
  var downloads = {
    save: function (opts) {
      return new Promise(function (resolve, reject) {
        try {
          var blob = opts.data instanceof Blob ? opts.data : new Blob([opts.data], { type: "application/octet-stream" });
          var url = URL.createObjectURL(blob);
          var a = document.createElement("a");
          a.href = url;
          a.download = opts.filename || "download";
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
          resolve();
        } catch (e) { reject(e); }
      });
    }
  };

  /* ------------------------------------------------------------------ assets */
  var IDB_NAME = "fipl-assets", IDB_STORE = "blobs";

  function idb() {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = function () {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) req.result.createObjectStore(IDB_STORE);
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function idbRun(mode, fn) {
    return idb().then(function (dbase) {
      return new Promise(function (resolve, reject) {
        var tx = dbase.transaction(IDB_STORE, mode);
        var store = tx.objectStore(IDB_STORE);
        var req = fn(store);
        tx.oncomplete = function () { resolve(req && req.result); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }

  function assetURL(id) {
    return idbRun("readonly", function (store) { return store.get(id); }).then(function (blob) {
      return blob ? URL.createObjectURL(blob) : "";
    });
  }

  var assets = {
    upload: function (blob) {
      var id = "a_" + randomId(12);
      return idbRun("readwrite", function (store) { store.put(blob, id); return null; })
        .then(function () { return { id: id, url: URL.createObjectURL(blob) }; });
    },
    delete: function (id) {
      return idbRun("readwrite", function (store) { store.delete(id); return null; });
    }
  };

  /* --------------------------------------------------------- cross-tab sync */
  window.addEventListener("storage", function (ev) {
    if (ev.key !== DB_KEY) return;
    data = readStore();
    notifyAll();
  });

  /* ------------------------------------------------------------------ bridge */
  window.FIPL_LOCAL = true;
  window.claude = {
    use: function (name) {
      var caps = { db: db, user: user, downloads: downloads, assets: assets };
      return Promise.resolve(caps[name] || null);
    }
  };
})();

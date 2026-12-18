// ジャンルの自動共有。Firebase Realtime Database の REST API とイベント配信（SSE）を直接使う。
//   index/{id}  = { updatedAt, base, deleted? }  更新の目印。全端末がここだけを見張る
//   genres/{id} = { updatedAt, json }            本体。目印が変わったものだけ取得する
// 書き込みは「base = サーバー上の版」のときだけルールで許可されるため、古い内容での上書きは起きない。
// 拒否されたら、最新版を取得して3者間で統合してから送り直す。
import { mergeGenres, sanitizeGenres, stampAfter } from './store.js';

const MAX_JSON = 6_000_000;
const PUSH_DELAY_MS = 1500;
const RETRY_MS = 30_000;

export const isDatabaseUrl = (url) =>
  /^https:\/\/[\w.-]+\.(firebaseio\.com|firebasedatabase\.app)\/?$|^http:\/\/localhost:\d+\/?$/.test(url);

const canShare = (id) => /^[A-Za-z0-9_-]{1,64}$/.test(id);

/**
 * store: store.js のモジュール。onChange(): 他の端末の変更を反映した。onStatus({ state, message }): 接続状態。
 * 戻り値の flush() は、すぐに同期して完了を待つ。
 */
export function startSharing({
  url, store, onChange = () => {}, onStatus = () => {},
  fetch = globalThis.fetch.bind(globalThis), EventSource = globalThis.EventSource, pushDelay = PUSH_DELAY_MS,
}) {
  const root = url.replace(/\/$/, '');
  const { state } = store;
  const tooLarge = new Map(); // 大きすぎて送れなかった版: id → updatedAt
  let index = null; // サーバー側の一覧。接続できるまで null
  let source = null;
  let timer = null;
  let timerAt = Infinity;
  let running = null;
  let again = false;

  async function request(path, options = {}) {
    const res = await fetch(`${root}/${path}.json`, { ...options, signal: AbortSignal.timeout(30_000) });
    if (res.status === 401 || res.status === 403) throw Object.assign(new Error('共有データベースが書き込みを受け付けませんでした'), { denied: true });
    if (!res.ok) throw new Error(`共有データベースでエラーが発生しました（${res.status}）`);
    return res.json();
  }

  async function pull(id) {
    const entry = index[id];
    if (entry.deleted) {
      const local = state.genres.get(id);
      const keep = state.pending[id] && local && local.updatedAt > entry.updatedAt;
      store.setSynced(id, entry.updatedAt, []);
      if (keep) return;
      store.clearPending(id);
      if (store.applyRemoteDelete(id, entry.updatedAt)) onChange();
      return;
    }
    const body = await request(`genres/${id}`);
    if (!body?.updatedAt) return; // 取得前に削除された。目印の更新が別に届く
    let remote = null;
    try { [remote] = sanitizeGenres([JSON.parse(body.json)]); } catch { /* 壊れたデータは無視する */ }
    const local = state.genres.get(id);
    const base = state.synced[id];
    index[id] = { updatedAt: body.updatedAt };
    store.setSynced(id, body.updatedAt, remote?.items.map((i) => i.id) ?? []);
    if (!remote || remote.id !== id) return;
    remote.updatedAt = body.updatedAt;
    if (!local && state.pending[id]) return; // こちらで削除した。削除をこのあと送る
    const unsent = local && (state.pending[id] || (!base && local.updatedAt > remote.updatedAt));
    if (!unsent) {
      store.applyRemote(remote);
    } else {
      const merged = mergeGenres(local, remote, base?.ids ?? []);
      const same = JSON.stringify({ ...merged, updatedAt: '' }) === JSON.stringify({ ...remote, updatedAt: '' });
      merged.updatedAt = same ? remote.updatedAt : stampAfter(local.updatedAt, remote.updatedAt);
      store.applyRemote(merged);
      if (same) store.clearPending(id); else store.markPending(id);
    }
    onChange();
  }

  async function push(id) {
    const base = index[id]?.updatedAt;
    const local = state.genres.get(id);
    if (!local && (!base || index[id].deleted)) return store.clearPending(id);
    let patch;
    let version;
    let ids = [];
    if (local) {
      const [genre] = sanitizeGenres([local]);
      version = genre.updatedAt === base ? stampAfter(base) : genre.updatedAt;
      const json = JSON.stringify({ ...genre, updatedAt: version });
      if (json.length > MAX_JSON) {
        if (tooLarge.get(id) !== version) onStatus({ state: 'error', message: `「${genre.name}」は画像の容量が大きすぎて共有できません。アップロードした画像を減らしてください` });
        tooLarge.set(id, version);
        return;
      }
      ids = genre.items.map((i) => i.id);
      patch = { [`genres/${id}`]: { updatedAt: version, json }, [`index/${id}`]: { updatedAt: version, ...(base && { base }) } };
    } else {
      version = stampAfter(base, state.deletedGenres[id]);
      patch = { [`genres/${id}`]: null, [`index/${id}`]: { updatedAt: version, base, deleted: true } };
    }
    const before = local?.updatedAt;
    await request('', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
    index[id] = { updatedAt: version, ...(!local && { deleted: true }) };
    store.setSynced(id, version, ids);
    // 送信中にさらに変更されていたら、未送信のまま残して次回送る
    if (state.genres.get(id)?.updatedAt === before) store.clearPending(id);
    else again = true;
  }

  async function syncOne(id) {
    for (let attempt = 0; ; attempt++) {
      if (index[id] && index[id].updatedAt !== state.synced[id]?.v) await pull(id);
      if (!state.pending[id]) return;
      try {
        return await push(id);
      } catch (e) {
        if (!e.denied || attempt >= 3) throw e;
        const latest = await request(`index/${id}`); // 他の端末が先に更新した
        if (latest) index[id] = latest; else delete index[id];
      }
    }
  }

  async function syncAll() {
    // 同梱ジャンルは最初から公開されているものなので、サーバーになければ登録する
    for (const id of store.bundledIds) if (!index[id] && state.genres.has(id)) store.markPending(id);
    let failure = null;
    for (const id of new Set([...Object.keys(index), ...Object.keys(state.pending)])) {
      if (!canShare(id)) { store.clearPending(id); continue; }
      try { await syncOne(id); } catch (e) { failure ??= e; } // 1件の失敗で残りを止めない
    }
    if (failure) {
      const message = failure.denied || /共有データベース/.test(failure.message) ? failure.message : '共有データベースに接続できませんでした';
      onStatus({ state: 'error', message });
      schedule(RETRY_MS);
    } else if (![...tooLarge].some(([id, v]) => state.pending[id] && state.genres.get(id)?.updatedAt === v)) {
      onStatus({ state: 'online' });
    }
  }

  function flush() {
    clearTimeout(timer);
    timer = null;
    timerAt = Infinity;
    if (!index) return Promise.resolve();
    again = true;
    running ??= (async () => {
      try {
        while (again) { again = false; await syncAll(); }
      } finally {
        running = null;
      }
    })();
    return running;
  }

  function schedule(ms) {
    const at = Date.now() + ms;
    if (timer && timerAt <= at) return; // 先に予定がある。連続した変更は1回にまとまる
    clearTimeout(timer);
    timerAt = at;
    timer = setTimeout(flush, ms);
  }

  function connect() {
    source?.close();
    source = new EventSource(`${root}/index.json`);
    const receive = (e) => {
      const { path, data } = JSON.parse(e.data);
      const key = path.slice(1);
      if (!key && e.type === 'put') index = data ?? {};
      else if (!index || key.includes('/')) return connect(); // 想定外の部分更新。全体を取り直す
      else {
        for (const [id, entry] of Object.entries(key ? { [key]: data } : data)) {
          if (entry?.updatedAt) index[id] = entry; else delete index[id];
        }
      }
      schedule(0);
    };
    source.addEventListener('put', receive);
    source.addEventListener('patch', receive);
    source.addEventListener('cancel', lost);
    source.addEventListener('error', () => {
      onStatus({ state: 'error', message: '共有データベースに接続できません。自動で再接続します' });
      if (source.readyState === 2) lost(); // ブラウザが再接続を諦めた
    });
  }

  function lost() {
    source.close();
    onStatus({ state: 'error', message: '共有データベースに接続できません。自動で再接続します' });
    setTimeout(connect, RETRY_MS);
  }

  onStatus({ state: 'connecting' });
  store.onPending(() => schedule(pushDelay));
  connect();
  return { flush };
}

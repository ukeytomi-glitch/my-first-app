// ジャンルの自動共有。通信そのものは cloud.js が受け持つ。
//   index/{id}  = { updatedAt, base, by, deleted? }  更新の目印と最後に変更した人。全端末がここだけを見張る
//   genres/{id} = { updatedAt, json }            本体。目印が変わったものだけ取得する
// 書き込みは「base = サーバー上の版」のときだけルールで許可されるため、古い内容での上書きは起きない。
//   creators/{id} = 作成者    edits/{id}/{お題}/{image|name|text|level} = { uid, at }  本体と同時に書き込む
// 拒否されたら、最新版を取得して3者間で統合してから送り直す。
import { mergeGenres, sanitizeGenres, stampAfter } from './store.js';

const MAX_JSON = 6_000_000;
const PUSH_DELAY_MS = 1500;
const RETRY_MS = 30_000;
const OFFLINE_MS = 8_000; // 短い切断では知らせない

const canShare = (id) => /^[A-Za-z0-9_-]{1,64}$/.test(id);

/**
 * store: store.js のモジュール。remote: cloud.js の接続。onChange(): 他の端末の変更を反映した。onStatus({ state, message }): 接続状態。
 * 戻り値の flush() は、すぐに同期して完了を待つ。
 */
export function startSharing({ remote, store, onChange = () => {}, onStatus = () => {}, pushDelay = PUSH_DELAY_MS }) {
  const { state } = store;
  const tooLarge = new Map(); // 大きすぎて送れなかった版: id → updatedAt
  let index = null; // サーバー側の一覧。接続できるまで null
  let connected = true;
  let offlineTimer = null;
  let timer = null;
  let timerAt = Infinity;
  let running = null;
  let again = false;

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
    const body = await remote.get(`genres/${id}`);
    if (!body?.updatedAt) return; // 取得前に削除された。目印の更新が別に届く
    let remoteGenre = null;
    try { [remoteGenre] = sanitizeGenres([JSON.parse(body.json)]); } catch { /* 壊れたデータは無視する */ }
    const local = state.genres.get(id);
    const base = state.synced[id];
    index[id] = { updatedAt: body.updatedAt };
    store.setSynced(id, body.updatedAt, remoteGenre?.items.map((i) => i.id) ?? []);
    if (!remoteGenre || remoteGenre.id !== id) return;
    remoteGenre.updatedAt = body.updatedAt;
    if (!local && state.pending[id]) return; // こちらで削除した。削除をこのあと送る
    const unsent = local && (state.pending[id] || (!base && !store.bundledIds.has(id) && local.updatedAt > remoteGenre.updatedAt));
    if (!unsent) {
      store.applyRemote(remoteGenre);
    } else {
      const merged = mergeGenres(local, remoteGenre, base?.ids ?? []);
      dropLostEdits(id, local, merged);
      const same = JSON.stringify({ ...merged, updatedAt: '' }) === JSON.stringify({ ...remoteGenre, updatedAt: '' });
      merged.updatedAt = same ? remoteGenre.updatedAt : stampAfter(local.updatedAt, remoteGenre.updatedAt);
      store.applyRemote(merged);
      if (same) {
        store.clearPending(id);
        store.clearEdits(id);
      } else if (!state.pending[id]) store.markPending(id); // 未送信なら、変更した人の記録を保つ
    }
    onChange();
  }

  /** 統合で相手の内容が採用されたお題には、こちらの編集者の記録を付けない。 */
  function dropLostEdits(id, local, merged) {
    const kept = new Map(merged.items.map((i) => [i.id, i.updatedAt]));
    const lost = Object.entries(state.pendingEdits[id] ?? {}).filter(([itemId]) => {
      const mine = local.items.find((i) => i.id === itemId);
      return !mine || kept.get(itemId) !== (mine.updatedAt ?? '');
    });
    if (lost.length) store.clearEdits(id, Object.fromEntries(lost));
  }

  async function push(id, user) {
    const base = index[id]?.updatedAt;
    const local = state.genres.get(id);
    if (!local && (!base || index[id].deleted)) return store.clearPending(id);
    let patch;
    let version;
    let ids = [];
    const marks = structuredClone(state.pendingEdits[id] ?? {});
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
      patch = { [`genres/${id}`]: { updatedAt: version, json }, [`index/${id}`]: { updatedAt: version, by: user.uid, ...(base && { base }) } };
      if (!base) patch[`creators/${id}`] = user.uid;
      for (const [itemId, fields] of Object.entries(marks)) {
        if (!ids.includes(itemId) || !canShare(itemId)) continue;
        for (const [f, { uid }] of Object.entries(fields)) if (uid === user.uid) patch[`edits/${id}/${itemId}/${f}`] = { uid, at: { '.sv': 'timestamp' } };
      }
    } else {
      version = stampAfter(base, state.deletedGenres[id]);
      patch = {
        [`genres/${id}`]: null, [`edits/${id}`]: null, [`scores/${id}`]: null,
        [`index/${id}`]: { updatedAt: version, base, by: user.uid, deleted: true },
      };
    }
    const before = local?.updatedAt;
    await remote.update(patch);
    store.clearEdits(id, marks);
    index[id] = { updatedAt: version, ...(!local && { deleted: true }) };
    store.setSynced(id, version, ids);
    // 送信中にさらに変更されていたら、未送信のまま残して次回送る
    if (state.genres.get(id)?.updatedAt === before) store.clearPending(id);
    else again = true;
  }

  async function syncOne(id) {
    for (let attempt = 0; ; attempt++) {
      if (index[id] && index[id].updatedAt !== state.synced[id]?.v) await pull(id);
      const user = remote.user();
      const owner = state.pending[id];
      if (!owner || !user || (owner !== true && owner !== user.uid)) return; // 変更した本人がログインするまで送らない
      if (!state.genres.has(id) && index[id] && !index[id].deleted && !user.admin && remote.creators[id] !== user.uid) {
        store.undoDelete(id); // 削除できるのは作成者と管理者だけ
        onStatus({ state: 'error', message: 'このジャンルを削除できるのは、作成者と管理者だけです' });
        continue;
      }
      try {
        return await push(id, user);
      } catch (e) {
        if (!e.denied || attempt >= 3) throw e;
        const latest = await remote.get(`index/${id}`); // 他の端末が先に更新した
        if (latest) index[id] = latest; else delete index[id];
      }
    }
  }

  async function syncAll() {
    // 同梱ジャンルがサーバーになければ、管理者の端末から登録する
    if (remote.user()?.admin) for (const id of store.bundledIds) if (!index[id] && state.genres.has(id)) store.markPending(id);
    let failure = null;
    for (const id of new Set([...Object.keys(index), ...Object.keys(state.pending)])) {
      if (!canShare(id)) { store.clearPending(id); continue; }
      try { await syncOne(id); } catch (e) { failure ??= e; } // 1件の失敗で残りを止めない
    }
    if (failure) {
      const message = failure.denied ? '共有データベースが書き込みを受け付けませんでした' : '共有データベースに接続できませんでした';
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
    if (!index || !connected) return Promise.resolve();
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

  onStatus({ state: 'connecting' });
  store.onPending(() => schedule(pushDelay));
  remote.watchConnection((on) => {
    connected = !!on;
    clearTimeout(offlineTimer);
    if (connected) schedule(0);
    else offlineTimer = setTimeout(() => onStatus({ state: 'error', message: '共有データベースに接続できません。自動で再接続します' }), OFFLINE_MS);
  });
  remote.watchIndex((value) => {
    index = Object.fromEntries(Object.entries(value).filter(([, entry]) => entry?.updatedAt));
    schedule(0);
  }, () => onStatus({ state: 'error', message: '共有データベースを読み込めませんでした' }));
  return { flush };
}

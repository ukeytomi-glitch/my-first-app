// プレイ記録・更新履歴・ランキングの送信。送れるまで端末の送信待ち（outbox）に残すので、途中で閉じても失われない。
import { betterScore } from './round.js';

const RESULT = ['correct', 'wrong', 'passed', 'asked', 'total', 'cleared', 'remaining'];
const pick = (row, keys) => Object.fromEntries(keys.map((k) => [k, row[k]]));

export function startRecords({ store, remote, onError = () => {}, retryMs = 30_000 }) {
  const { state } = store;
  let running = null;
  let again = false;
  let timer = null;

  async function submitScore(row, at) {
    const path = `scores/${row.genreId}/${row.mode}/${row.uid}`;
    const score = { ...pick(row, RESULT), at };
    for (let attempt = 0; ; attempt++) {
      const best = await remote.get(path); // 別の端末で、もっと良い記録を出していることがある
      if (best && !betterScore(score, best)) return;
      try { return await remote.update({ [path]: score }); } catch (e) { if (!e.denied || attempt) throw e; }
    }
  }

  async function send(id, { table, row }) {
    const at = Math.min(Date.parse(row.at), remote.now());
    const body = table === 'plays'
      ? { ...pick(row, ['uid', 'genreId', 'genreName', 'mode', ...RESULT]), ranked: !!row.ranked, at }
      : { ...pick(row, ['uid', 'action', 'genreId', 'genreName', 'itemCount']), at };
    try {
      await remote.update({ [`${table}/${id}`]: body });
    } catch (e) {
      // 前回の送信が届いていて、返事だけ受け取れなかった場合は成功とみなす
      if (!e.denied || (await remote.get(`${table}/${id}`))?.uid !== row.uid) throw e;
    }
    if (row.ranked) await submitScore(row, at);
  }

  async function sendAll() {
    const user = remote.user();
    if (!user) return;
    for (const [id, entry] of Object.entries(state.outbox)) {
      if (entry.row.uid !== user.uid) continue; // 別の人の記録は、その人がログインしたときに送る
      try {
        await send(id, entry);
      } catch (e) {
        if (!e.denied) { // 通信の失敗。残しておいて送り直す
          clearTimeout(timer);
          timer = setTimeout(flush, retryMs);
          timer.unref?.();
          return;
        }
        onError(entry.row.ranked ? 'ランキングに記録できませんでした' : '履歴を共有できませんでした');
      }
      store.clearOutbox(id);
    }
  }

  function flush() {
    again = true;
    running ??= (async () => {
      try { while (again) { again = false; await sendAll(); } } finally { running = null; }
    })();
    return running;
  }

  store.onOutbox(flush);
  return { flush };
}

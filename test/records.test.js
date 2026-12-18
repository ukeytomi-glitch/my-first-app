import test from 'node:test';
import assert from 'node:assert/strict';
import { startRecords } from '../js/records.js';
import { betterScore } from '../js/round.js';
import { cleanUserName, userNameKey } from '../js/store.js';
import { fakeDatabase } from './support/firebase.js';

let serial = 0;
async function client(server, uid) {
  const store = await import(`../js/store.js?records=${++serial}`);
  const errors = [];
  store.state.user = { uid, name: uid };
  const remote = server.remote(uid);
  const { flush } = startRecords({ store, remote, onError: (m) => errors.push(m), retryMs: 1e6 });
  const play = (correct, over) => store.addPlay({
    player: uid, uid, ranked: true, genreId: 'g', genreName: 'G', mode: 'jikkuri',
    correct, wrong: 0, passed: 0, asked: correct + 1, total: 50, cleared: false, remaining: 0, ...over,
  });
  return { store, remote, flush, play, errors };
}
const database = () => fakeDatabase({ index: { g: { updatedAt: '2026-01-01T00:00:00.000Z' } } });

test('最高成績だけがランキングに残り、履歴には全部残る', async () => {
  const server = database();
  const a = await client(server, 'A');
  const a2 = await client(server, 'A'); // 同じ人の別の端末
  a.play(5); await a.flush();
  a2.play(9); await a2.flush();
  a.play(7); await a.flush();
  assert.equal(server.data.scores.g.jikkuri.A.correct, 9);
  assert.equal(Object.keys(server.data.plays).length, 3);
  assert.deepEqual([a.store.state.outbox, a.errors], [{}, []]);
});

test('練習と、ほかの名前で遊んだ記録はランキングに載らない', async () => {
  const server = database();
  const a = await client(server, 'A');
  a.play(5, { ranked: false });
  a.play(6, { ranked: false, uid: '', player: 'ゲスト' });
  await a.flush();
  assert.equal(server.data.scores, undefined);
  assert.deepEqual(Object.values(server.data.plays).map((p) => p.uid), ['A']);
});

test('通信できない間の記録は残り、つながったら送られる', async () => {
  const server = database();
  const a = await client(server, 'A');
  server.online = false;
  a.play(5); await a.flush();
  assert.equal(Object.keys(a.store.state.outbox).length, 1);
  server.online = true;
  await a.flush();
  assert.equal(server.data.scores.g.jikkuri.A.correct, 5);
  assert.deepEqual(a.store.state.outbox, {});
});

test('履歴の返事だけ失敗しても、二重に記録せずランキングまで送る', async () => {
  const server = database();
  const a = await client(server, 'A');
  const { update } = a.remote;
  let drop = true;
  a.remote.update = async (patch) => { await update(patch); if (drop) { drop = false; throw new Error('切断'); } };
  a.play(5);
  await a.flush(); await a.flush();
  assert.equal(drop, false);
  assert.equal(Object.keys(server.data.plays).length, 1);
  assert.equal(server.data.scores.g.jikkuri.A.correct, 5);
});

test('順位は、正解数、不正解の少なさ、残り時間の順で決まる', () => {
  const s = (correct, wrong, remaining) => ({ correct, wrong, remaining });
  assert.equal(betterScore(s(6, 9, 0), s(5, 0, 9)), true);
  assert.equal(betterScore(s(5, 1, 0), s(5, 2, 9)), true);
  assert.equal(betterScore(s(5, 1, 3), s(5, 1, 2)), true);
  assert.equal(betterScore(s(5, 1, 2), s(5, 1, 2)), false);
});

test('名前の表記をそろえ、使えない文字を断る', () => {
  assert.equal(cleanUserName('  Ｔａｒｏ　 山田\u200b '), 'Taro 山田');
  assert.equal(userNameKey('ＴＡＲＯ'), userNameKey('taro'));
  for (const bad of ['', '   ', 'a/b', 'a.b', 'a#b', '[a]', '$a', '℀', 'あ'.repeat(21)]) assert.equal(cleanUserName(bad), '');
});

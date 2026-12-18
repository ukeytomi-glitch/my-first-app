import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeDatabase } from './support/firebase.js';

const V1 = '2026-01-01T00:00:00.000Z';
const V2 = '2026-01-02T00:00:00.000Z';
const score = (over = {}) => ({ correct: 5, wrong: 1, passed: 1, asked: 8, total: 20, cleared: false, remaining: 0, at: Date.now(), ...over });
const genre = (v) => ({ updatedAt: v, json: '{}' });

function setup() {
  const db = fakeDatabase({
    users: { A: { name: 'Aさん', key: 'aさん' }, B: { name: 'Bさん', key: 'bさん' }, M: { name: '管理者', key: '管理者' } },
    names: { aさん: 'A', bさん: 'B', 管理者: 'M' },
    admins: { M: true },
    index: { old: { updatedAt: V1 } }, // ログイン導入前のジャンル
    genres: { old: genre(V1) },
  });
  const ok = (uid, patch) => assert.doesNotThrow(() => db.update(patch, uid));
  const ng = (uid, patch) => assert.throws(() => db.update(patch, uid), { denied: true });
  return { db, ok, ng };
}
const rename = (uid, name, old) => ({ [`users/${uid}`]: { name, key: name.toLowerCase() }, [`names/${name.toLowerCase()}`]: uid, ...(old && { [`names/${old}`]: null }) });

test('名前は1アカウントに1つで、重複できない', () => {
  const { db, ok, ng } = setup();
  ok('C', rename('C', 'Taro'));
  ng('D', rename('D', 'TARO')); // 大文字小文字だけの違い
  ng('D', { 'users/D': { name: 'Taro', key: 'taro' } });
  ng('D', { 'users/D': { name: 'Taro', key: 'other' }, 'names/other': 'D' });
  ng('D', rename('C', 'Jiro', 'taro')); // 他人の改名
  ng('C', rename('C', 'Jiro')); // 前の名前を予約したまま増やす
  ng('C', { 'names/extra': 'C' });
  ng('C', { 'names/taro': null });
  ng('C', { 'users/C': null });
  ok('C', rename('C', 'Jiro', 'taro'));
  ok('D', rename('D', 'Taro'));
  ng(null, rename('E', 'E'));
  ng('E', rename('E', 'あ'.repeat(21)));
  assert.equal(db.data.names.jiro, 'C');
});

test('ジャンルの編集は名前を登録した人だけで、他人の名前では記録できない', () => {
  const { ok, ng } = setup();
  const edit = (by, extra) => ({ 'genres/old': genre(V2), 'index/old': { updatedAt: V2, base: V1, by }, ...extra });
  ng(null, edit('A'));
  ng('Z', edit('Z'));
  ng('A', edit('B'));
  ng('A', { 'genres/old': genre(V2) });
  ng('A', edit('A', { 'edits/old/i1/name': { uid: 'B', at: { '.sv': 'timestamp' } } }));
  ng('A', edit('A', { 'edits/old/i1/name': { uid: 'A', at: 5 } }));
  ng('A', { 'edits/old/i1/name': { uid: 'A', at: { '.sv': 'timestamp' } } });
  ng('A', { 'index/old': { updatedAt: V2, base: 'x', by: 'A' } });
  ng('A', edit('A', { 'edits/old/i1/other': { uid: 'A', at: { '.sv': 'timestamp' } } }));
  ok('A', edit('A', Object.fromEntries(['name', 'text', 'image', 'level'].map((f) => [`edits/old/i1/${f}`, { uid: 'A', at: { '.sv': 'timestamp' } }]))));
  ng('B', { 'edits/old': null });
});

test('作成者は作ったときに一度だけ記録でき、後から変えられるのは管理者だけ', () => {
  const { ok, ng } = setup();
  const create = (creator) => ({ 'genres/g': genre(V1), 'index/g': { updatedAt: V1, by: 'A' }, 'creators/g': creator });
  ng('A', { 'creators/old': 'A' });
  ng('A', create('B'));
  ok('A', create('A'));
  ng('B', { 'creators/g': 'B' });
  ok('M', { 'creators/old': 'B' });
  ng('M', { 'creators/old': 'いない人' });
  ng('A', { 'admins/A': true });
});

test('削除できるのは作成者と管理者だけ', () => {
  const { db, ok, ng } = setup();
  const remove = (by) => ({ 'genres/old': null, 'edits/old': null, 'scores/old': null, 'index/old': { updatedAt: V2, base: V1, by, deleted: true } });
  ok('A', { 'scores/old/jikkuri/A': score() });
  ng('A', remove('A'));
  ng('A', { 'genres/old': null });
  ng('A', { 'scores/old': null });
  ok('M', { 'creators/old': 'A' });
  ng('B', remove('B'));
  ok('A', remove('A'));
  assert.equal(db.data.scores, undefined);
  ng('A', { 'scores/old/jikkuri/A': score() });
});

test('ランキングは本人の、今より良い、ありえる成績だけを受け付ける', () => {
  const { ok, ng } = setup();
  const put = (uid, over, owner = uid, path = 'old/jikkuri') => [uid, { [`scores/${path}/${owner}`]: score(over) }];
  ng(...put(null, {}, 'A'));
  ng(...put('A', {}, 'B'));
  ng(...put('Z', {}));
  ng(...put('A', {}, 'A', 'none/jikkuri'));
  ng(...put('A', {}, 'A', 'old/other'));
  for (const bad of [{ correct: 8 }, { correct: 181, asked: 500, total: 500 }, { correct: 1.5 }, { correct: -1 }, { correct: '9' }, { asked: 21 }, { wrong: 9 },
    { remaining: 10 }, { cleared: true }, { cleared: true, correct: 19, passed: 1, asked: 20, remaining: 46 }, { at: Date.now() + 3_600_000 }, { extra: 1 }]) ng(...put('A', bad));
  ok(...put('A', {}));
  ng(...put('A', {})); // 同じ成績
  ng(...put('A', { correct: 4 }));
  ng(...put('A', { wrong: 2 }));
  ok(...put('A', { wrong: 0 }));
  ok(...put('A', { correct: 6, wrong: 3 }));
  ok(...put('A', { cleared: true, correct: 20, wrong: 0, passed: 0, asked: 20, remaining: 3.2 }));
  ok(...put('A', { cleared: true, correct: 20, wrong: 0, passed: 0, asked: 20, remaining: 3.3 }));
  ng('B', { 'scores/old/jikkuri/A': null });
  ng('A', { 'scores/old/jikkuri/A': null });
  ok('M', { 'scores/old/jikkuri/A': null });
});

test('履歴は本人の名前で追加だけでき、書き換えや削除はできない', () => {
  const { ok, ng } = setup();
  const play = (uid) => ({ ...score(), uid, genreId: 'old', genreName: '古い', mode: 'gangan', ranked: false });
  const log = (uid) => ({ uid, at: Date.now(), action: '編集', genreId: 'old', genreName: '古い', itemCount: 3 });
  for (const [table, row] of [['plays', play], ['log', log]]) {
    ng('A', { [`${table}/1`]: row('B') });
    ng(null, { [`${table}/1`]: row('A') });
    ok('A', { [`${table}/1`]: row('A') });
    ng('A', { [`${table}/1`]: row('A') });
    ng('A', { [`${table}/1`]: null });
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { isDatabaseUrl, startSharing } from '../js/share.js';
import { mergeGenres } from '../js/store.js';

/** firebase/database.rules.json の版チェックを再現した共有データベース。 */
function fakeServer() {
  const data = { index: {}, genres: {} };
  const streams = new Set();
  const server = { data, online: true, reads: 0, patches: 0 };
  const reply = (status, body) => ({ status, ok: status < 400, json: async () => structuredClone(body) });
  server.fetch = async (url, { method = 'GET', body } = {}) => {
    if (!server.online) throw new TypeError('offline');
    const path = new URL(url).pathname.replace(/\.json$/, '').split('/').filter(Boolean);
    if (method === 'GET') {
      server.reads++;
      return reply(200, path.reduce((o, k) => o?.[k], data) ?? null);
    }
    server.patches++;
    const patch = JSON.parse(body);
    for (const [key, value] of Object.entries(patch)) {
      const [table, id] = key.split('/');
      const stamp = patch[`index/${id}`];
      if (table === 'index' && value.base !== data.index[id]?.updatedAt) return reply(401, {});
      if (table === 'genres' && (value ? value.updatedAt !== stamp.updatedAt || stamp.deleted : !stamp.deleted)) return reply(401, {});
    }
    for (const [key, value] of Object.entries(patch)) {
      const [table, id] = key.split('/');
      if (value) data[table][id] = value; else delete data[table][id];
      if (table === 'index') streams.forEach((s) => s.emit({ path: `/${id}`, data: value }));
    }
    return reply(200, {});
  };
  server.EventSource = class extends EventTarget {
    constructor() { super(); streams.add(this); queueMicrotask(() => this.emit({ path: '/', data: data.index })); }
    emit(message) { this.dispatchEvent(Object.assign(new Event('put'), { data: JSON.stringify(message) })); }
    close() { streams.delete(this); }
  };
  return server;
}

let serial = 0;
async function client(server, prepare) {
  const store = await import(`../js/store.js?client=${++serial}`); // 端末ごとに独立した状態
  prepare?.(store);
  const status = [];
  const { flush } = startSharing({
    url: 'http://localhost:1', store, pushDelay: 1e6, onStatus: (s) => status.push(s),
    fetch: server.fetch, EventSource: server.EventSource,
  });
  await Promise.resolve();
  await flush();
  return { store, flush, status, genre: (id) => store.state.genres.get(id) };
}

const create = (c, itemNames = ['犬', '猫']) => c.store.saveGenre({ name: '動物', hint: '', itemNames, user: 'A' }).id;

async function pair(itemNames) {
  const server = fakeServer();
  const a = await client(server);
  const b = await client(server);
  const id = create(a, itemNames);
  await a.flush(); await b.flush();
  const settle = async () => { for (const c of [a, b, a, b]) await c.flush(); };
  return { server, a, b, id, settle };
}

test('新しいジャンルが他の端末と、後から開いた端末に届く', async () => {
  const { server, b, id } = await pair();
  assert.deepEqual(b.genre(id).items.map((i) => i.name), ['犬', '猫']);
  assert.equal((await client(server)).genre(id).name, '動物');
  assert.equal(server.patches, 1); // 受信した内容を送り返さない
});

test('同時に別のお題を変更しても、両方の変更が残る', async () => {
  const { a, b, id, settle } = await pair();
  const [dog, cat] = [a.genre(id).items[0], b.genre(id).items[1]];
  dog.name = 'いぬ'; a.store.touchGenre(a.genre(id), dog);
  cat.level = 'hard'; b.store.touchGenre(b.genre(id), cat);
  await settle();
  for (const c of [a, b]) {
    assert.deepEqual(c.genre(id).items.map((i) => [i.name, i.level]), [['いぬ', 'normal'], ['猫', 'hard']]);
    assert.deepEqual(c.store.state.pending, {});
  }
  assert.equal(b.genre(id).items[1], cat); // 画面が持つ参照は切れない
});

test('削除は全員に届き、後から開いた端末でも復活しない', async () => {
  const { server, a, b, id, settle } = await pair();
  b.store.deleteGenre(b.genre(id), 'B');
  await settle();
  assert.equal(a.genre(id), undefined);
  assert.equal(server.data.genres[id], undefined);
  assert.equal((await client(server)).genre(id), undefined);
});

test('オフライン中の変更は、つながったときに送られる', async () => {
  const { server, a, b, id, settle } = await pair();
  server.online = false;
  a.genre(id).items[0].name = 'いぬ'; a.store.touchGenre(a.genre(id), a.genre(id).items[0]);
  await a.flush();
  assert.equal(a.status.at(-1).state, 'error');
  assert.equal(a.store.state.pending[id], true);
  server.online = true;
  await settle();
  assert.equal(b.genre(id).items[0].name, 'いぬ');
  assert.equal(a.status.at(-1).state, 'online');
});

test('共有開始前に作ったジャンルは、勝手に公開しない', async () => {
  const server = fakeServer();
  let id;
  const a = await client(server, (store) => { id = create({ store }); });
  assert.equal(a.store.isLocalOnly(a.genre(id)), true);
  assert.deepEqual(server.data.index, {});
  a.store.touchGenre(a.genre(id));
  await a.flush();
  assert.ok(server.data.index[id]);
  assert.equal(a.store.isLocalOnly(a.genre(id)), false);
});

test('統合では、片方の追加を残し、片方の削除を反映する', () => {
  const g = (updatedAt, ids) => ({ id: 'g', name: 'G', updatedAt, items: ids.map((id) => ({ id, name: id })) });
  const merged = mergeGenres(g('2026-01-02T00:00:00Z', ['a', 'c', 'x']), g('2026-01-01T00:00:00Z', ['a', 'b', 'y']), ['a', 'b', 'c']);
  assert.deepEqual(merged.items.map((i) => i.id), ['a', 'x', 'y']);
});

test('共有先のURLを確認する', () => {
  assert.equal(isDatabaseUrl('https://a-default-rtdb.asia-southeast1.firebasedatabase.app'), true);
  assert.equal(isDatabaseUrl('https://a-default-rtdb.firebaseio.com/'), true);
  for (const url of ['', 'https://example.com', 'http://a.firebaseio.com']) assert.equal(isDatabaseUrl(url), false);
});

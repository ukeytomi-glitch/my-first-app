import test from 'node:test';
import assert from 'node:assert/strict';
import { checkImages, isBroken, loadImage } from '../js/images.js';

const tries = {};
globalThis.Image = class {
  naturalWidth = 100;
  naturalHeight = 100;
  set src(url) {
    tries[url] = (tries[url] ?? 0) + 1;
    if (url === 'slow') return; // 応答なし
    const ok = url === 'ok' || (url === 'flaky' && tries[url] > 1);
    queueMicrotask(() => (ok ? this.onload() : this.onerror()));
  }
};

test('表示できない画像だけに印を付け、一時的な失敗や再表示では付けない', async () => {
  let results = 0;
  const urls = ['ok', 'bad', 'bad', 'flaky', 'data:image/png;base64,x'];
  await checkImages(urls, () => { results++; });
  assert.deepEqual(['ok', 'bad', 'flaky'].map(isBroken), [false, true, false]);
  assert.equal(results, 3);
  await checkImages(urls);
  assert.deepEqual(tries, { ok: 1, bad: 2, flaky: 2 }); // 調べ終わった画像は再度読み込まない
});

test('応答が遅いだけの画像は、表示できないと決めつけない', async () => {
  assert.equal(await loadImage('slow', 5), null);
  assert.equal(isBroken('slow'), false);
});

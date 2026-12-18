import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEntries, questionText, toLine, typeOf } from '../js/quiz.js';
import { playableItems, sanitizeGenres, saveGenre, state } from '../js/store.js';

const names = (type, text) => parseEntries(type, text).entries.map((e) => [e.text, e.name]);

test('穴埋めは【】の中を答えにし、出題では隠す', () => {
  const { entries } = parseEntries('cloze', '日本一高い山は【富士山】です\n【徳川家康】が開いた【江戸】幕府');
  assert.deepEqual(entries.map((e) => e.name), ['富士山', '徳川家康 / 江戸']);
  const shown = entries.map((e) => questionText('cloze', e));
  assert.equal(shown[0], '日本一高い山は【　？　】です');
  assert.ok(!shown[1].includes('江戸'));
});

test('書式の違う行を、行番号つきで知らせる', () => {
  const cloze = parseEntries('cloze', '答えなし\n\n空の【】です\n片方【だけ\n【全部】\n正しい【文】です');
  assert.deepEqual(cloze.errors.map((e) => e.line), [1, 3, 4, 5]);
  assert.equal(cloze.entries.length, 1);
  assert.deepEqual(parseEntries('reading', '海豚\n海豚　いるか').errors.map((e) => e.line), [1]);
  assert.equal(parseEntries('cloze', `${'あ'.repeat(500)}【い】`).errors.length, 1);
});

test('読み方は、空白・タブ・読点で区切れる', () => {
  assert.deepEqual(names('reading', '海豚　いるか\n放出 はなてん\n向日葵\tひまわり\n秋刀魚、さんま\n土筆, つくし'),
    [['海豚', 'いるか'], ['放出', 'はなてん'], ['向日葵', 'ひまわり'], ['秋刀魚', 'さんま'], ['土筆', 'つくし']]);
  assert.deepEqual(names('reading', 'New York\tニューヨーク'), [['New York', 'ニューヨーク']]); // タブを優先する
});

test('文字のクイズは問題で重複を判定し、同じ答えは許す', () => {
  const r = parseEntries('reading', '海豚　いるか\n鯆　いるか\n海豚　かいとん');
  assert.deepEqual([r.entries.length, r.duplicates], [2, 1]);
});

test('編集欄に戻して保存し直しても変わらない', () => {
  for (const [type, text] of [['image', '犬\n猫'], ['cloze', 'A【B】C【D】'], ['reading', 'New York\tニューヨーク']]) {
    const { entries } = parseEntries(type, text);
    assert.deepEqual(parseEntries(type, entries.map((e) => toLine(type, e)).join('\n')).entries, entries);
  }
});

test('答えだけを直すと、お題のIDと難易度が残る', () => {
  const save = (text, id) => saveGenre({ id, name: '難読', hint: '', type: 'reading', entries: parseEntries('reading', text).entries });
  const g = save('海豚　いろか\n放出　はなてん');
  g.items[0].level = 'hard';
  const { id } = g.items[0];
  save('海豚　いるか', g.id);
  assert.deepEqual(g.items.map((i) => [i.id, i.name, i.level]), [[id, 'いるか', 'hard']]);
  assert.equal(playableItems(state.genres.get(g.id)).length, 1);
});

test('共有や書き出しで種類と問題文が残り、画像のジャンルの形は変わらない', () => {
  const [text, image, odd] = sanitizeGenres([
    { id: 'a', name: 'A', type: 'cloze', items: [{ id: 'i', name: 'B', text: 'A【B】' }] },
    { id: 'b', name: 'B', items: [{ id: 'i', name: '犬' }] },
    { id: 'c', name: 'C', type: '不明', items: [] }]);
  assert.deepEqual([text.type, text.items[0].text], ['cloze', 'A【B】']);
  assert.deepEqual(['type' in image, 'text' in image.items[0], typeOf(odd)], [false, false, 'image']);
});

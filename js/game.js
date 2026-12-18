// ゲーム画面: 画像の先読み → 3秒カウントダウン → 45秒ラウンド → 結果
import { Round, ROUND_MS, WARN_MS } from './round.js';
import { loadImage, mapLimit } from './images.js';
import { play } from './audio.js';
import { LEVELS, addPlay, levelOf, playableItems } from './store.js';
import { button, h } from './ui.js';

const KEYS = { KeyO: 'correct', KeyX: 'wrong', KeyP: 'pass' };
const DOUBLE_TAP_MS = 250;

/** 戻り値は中断関数。onFinish(record) は終了時、onAbort(message) は中止時に呼ばれる。 */
export function runGame(root, { genre, player, onFinish, onAbort }) {
  let stopped = false;
  let interval = null;
  let timeout = null;
  let round = null;
  let lastAdvance = -Infinity;
  let lastSecond = null;

  const hits = h('span', {}, '◯ 0');
  const misses = h('span', {}, '× 0');
  const score = h('div', { class: 'score' }, hits, misses);
  const time = h('div', { class: 'time', role: 'timer' }, '45.0');
  const left = h('div', { class: 'who' }, player);
  const bar = h('i');
  const stage = h('div', { class: 'stage dark' }, h('p', {}, '画像を読み込んでいます…'));
  const control = (cls, action, label, name, key) =>
    h('button', { type: 'button', class: cls, disabled: true, onclick: () => act(action) }, label, h('small', {}, `${name}［${key}］`));
  const controls = [
    control('ok', 'correct', '◯', '正解', 'O'),
    control('ng', 'wrong', '×', '不正解', 'X'),
    control('ps', 'pass', 'パス', '答えを見る', 'P'),
  ];
  const frame = h('div', { style: 'display:contents' },
    h('div', { class: 'hud' }, score, time, h('div', {}, left, button('中断', () => { stop(); onAbort(); }, 'small'))),
    h('div', { class: 'gauge' }, bar), stage, h('div', { class: 'controls' }, controls));
  root.replaceChildren(frame);

  const enable = (on) => controls.forEach((c) => { c.disabled = !on; });
  const wait = (ms) => new Promise((r) => { timeout = setTimeout(r, ms); });

  function act(action) {
    if (!round) return;
    // 連打で次の問題まで答えてしまうのを防ぐ
    if (performance.now() - lastAdvance < DOUBLE_TAP_MS) return;
    round[action]();
  }

  function onKey(e) {
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || !KEYS[e.code]) return;
    e.preventDefault();
    act(KEYS[e.code]);
  }
  document.addEventListener('keydown', onKey);

  function stop() {
    stopped = true;
    clearInterval(interval);
    clearTimeout(timeout);
    document.removeEventListener('keydown', onKey);
  }

  function showBig(text, cls = 'dark') {
    stage.className = `stage ${cls}`;
    stage.replaceChildren(h('div', { class: 'big-text' }, text));
  }

  const handlers = {
    question({ img }) {
      lastAdvance = performance.now();
      stage.className = 'stage';
      stage.querySelectorAll('img, .answer, .big-text').forEach((el) => el.remove());
      stage.prepend(img);
      left.textContent = `${player}　${round.index + 1} / ${round.queue.length}問`;
      enable(true);
    },
    correct({ name }) {
      play('correct');
      hits.textContent = `◯ ${round.correctCount}`;
      stage.querySelector('.hit')?.remove();
      const hit = h('div', { class: 'hit' }, name);
      stage.append(hit);
      setTimeout(() => hit.remove(), 1000);
    },
    wrong() {
      play('wrong');
      misses.textContent = `× ${round.wrongCount}`;
      stage.classList.add('missed'); // 次の問題に進むまで赤枠を出す
    },
    pass({ name }) {
      play('pass');
      enable(false);
      stage.querySelector('.hit')?.remove();
      stage.append(h('div', { class: 'answer' }, name));
    },
    warning() { play('warning'); frame.querySelector('.hud').parentElement.classList.add('warn'); },
    clear: () => finish('clear', 'クリア！'),
    timeup: () => finish('timeup', '時間切れ'),
  };

  async function finish(sound, text) {
    clearInterval(interval);
    document.removeEventListener('keydown', onKey);
    enable(false);
    paint();
    const record = { player, genreId: genre.id, genreName: genre.name, ...round.summary() };
    addPlay(record); // 演出中に閉じられても残るよう先に保存する
    play(sound);
    showBig(text, 'dark finish');
    await wait(2200);
    if (stopped) return;
    stop();
    onFinish(record);
  }

  function paint() {
    // 0.0 表示のまま操作できる瞬間を作らないよう切り上げる
    time.textContent = (Math.ceil(round.remainingMs / 100) / 10).toFixed(1);
    bar.style.transform = `scaleX(${round.remainingMs / ROUND_MS})`;
  }

  function tick() {
    round.tick();
    if (round.outcome) return;
    paint();
    const second = Math.ceil(round.remainingMs / 1000);
    if (round.remainingMs < WARN_MS - 500 && second !== lastSecond) play('tick');
    lastSecond = second;
  }

  (async () => {
    const all = playableItems(genre);
    let loaded = 0;
    const ready = (await mapLimit(all, 6, async (item) => {
      if (stopped) return null;
      const img = await loadImage(item.image.url, 8000);
      stage.firstChild.textContent = `画像を読み込んでいます… ${++loaded} / ${all.length}`;
      if (img) img.alt = '出題画像'; // 答えは入れない
      return img && { name: item.name, img, weight: LEVELS[levelOf(item)].weight };
    })).filter(Boolean);
    if (stopped) return;
    if (!ready.length) {
      stop();
      onAbort('表示できる画像がありませんでした。ジャンルの画像を確認してください。');
      return;
    }
    for (const n of ['3', '2', '1']) {
      showBig(n);
      play('count');
      await wait(1000);
      if (stopped) return;
    }
    showBig('スタート！', 'dark finish');
    play('start');
    await wait(600);
    if (stopped) return;
    round = new Round(ready, { onEvent: (type, data) => handlers[type](data) });
    round.start();
    interval = setInterval(tick, 50);
  })();

  return stop;
}

import { DATABASE_URL } from './config.js';
import { play, setMuted, unlockAudio } from './audio.js';
import { runGame } from './game.js';
import {
  PROVIDERS, buildQuery, checkImages, checkTavilyKey, cleanTavilyKey, fileToDataUrl, findImage, isBroken, loadImage, mapLimit, searchImages,
} from './images.js';
import { MODES, modeOf } from './round.js';
import { isDatabaseUrl, startSharing } from './share.js';
import * as store from './store.js';
import {
  LEVELS, addPlayer, deleteGenre, exportAll, exportGenres, genreNameTaken, importData, isLocalOnly, levelOf, openStore, parseItems,
  playableItems, removePlayer, saveGenre, state, touchGenre, updateSettings,
} from './store.js';
import { button, download, eyeIcon, field, formatDate, h, picture, toast } from './ui.js';

const app = document.getElementById('app');
const session = { player: '', genreId: null }; // 今の挑戦者と選択中のジャンル
const jobs = new Map(); // 画像取得中のジャンル: id → { done, total }
let current = { view: null, arg: null };
let stopGame = null;
const sharing = isDatabaseUrl(DATABASE_URL);
let shareStatus = { state: 'connecting' };

const NAV = { home: 'プレイ', genres: 'ジャンル', history: '履歴', settings: '設定', help: '使い方' };
const views = { home, game, result, genres, genreForm, genreImages, history, settings, help };

function go(view, arg) {
  stopGame?.();
  stopGame = null;
  current = { view, arg };
  document.body.classList.toggle('playing', view === 'game');
  const tab = { genreForm: 'genres', genreImages: 'genres', result: 'home' }[view] ?? view;
  document.getElementById('nav').replaceChildren(...Object.entries(NAV).map(([id, label]) =>
    h('button', { type: 'button', 'aria-current': id === tab && 'page', onclick: () => go(id) }, label)));
  views[view](arg);
  window.scrollTo(0, 0);
}

const render = (...nodes) => app.replaceChildren(...nodes.flat().filter(Boolean));
let brokenOnly = null; // 表示できないお題だけに絞っているジャンルのID
let updateChecks = () => {}; // 開いているお題画面に、画像の確認結果を反映する
const genreList = () => [...state.genres.values()].sort((a, b) => a.name.localeCompare(b.name, 'ja'));

// ---- 共有 ----

const shareText = () => (!sharing ? 'ジャンルはこの端末の中だけに保存されます。'
  : { connecting: '共有データベースに接続しています…', online: '自動共有: オン。追加や変更は全員に反映されます。', error: shareStatus.message }[shareStatus.state]);

const shareLine = () => h('p', { class: `dim share ${shareStatus.state === 'error' ? 'error' : ''}`, role: 'status' }, shareText());

function onShareStatus(status) {
  if (status.state === 'error' && status.message !== shareStatus.message) toast(status.message);
  shareStatus = status;
  document.querySelectorAll('.share').forEach((el) => el.replaceWith(shareLine()));
}

// 他の人の変更で一覧を描き直す。入力中やボタンを押している最中は、終わるまで待つ。
let refreshTimer;
let pressing = false;
function refreshSoon() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    if (!['home', 'genres', 'genreImages'].includes(current.view)) return;
    if (pressing || document.querySelector('dialog[open]') || document.activeElement?.matches('input, select, textarea')) return refreshSoon();
    const { scrollX, scrollY } = window;
    views[current.view](current.arg);
    window.scrollTo(scrollX, scrollY);
  }, 300);
}
document.addEventListener('pointerdown', () => { pressing = true; });
for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => { pressing = false; });

// ---- プレイ ----

function home() {
  const nameInput = h('input', {
    value: state.players.includes(session.player) ? '' : session.player, placeholder: '名前を入力', maxlength: 30,
    oninput: () => { session.player = nameInput.value.trim(); sync(); },
  });
  const chips = state.players.map((p) => h('button', {
    type: 'button', class: 'chip',
    onclick: () => { session.player = p; nameInput.value = ''; sync(); },
  }, p));
  const list = genreList();
  const tiles = list.map((g) => {
    const n = playableItems(g).length;
    return h('button', {
      type: 'button', class: 'tile', disabled: !n,
      onclick: () => { session.genreId = g.id; sync(); },
    }, h('strong', {}, g.name), h('span', {}, n ? `${n}問` : '使える画像がありません'));
  });
  const modes = Object.entries(MODES).map(([id, m]) => h('button', {
    type: 'button', class: 'mode', onclick: () => { updateSettings({ mode: id }); sync(); },
  }, h('strong', {}, m.label), h('span', {}, m.text)));
  const startButton = button('スタート', start, 'buzzer');
  const note = h('p', { role: 'status' });

  function sync() {
    chips.forEach((c, i) => c.setAttribute('aria-pressed', String(state.players[i] === session.player)));
    tiles.forEach((t, i) => t.setAttribute('aria-pressed', String(list[i].id === session.genreId)));
    const mode = modeOf(state.settings.mode);
    modes.forEach((m, i) => m.setAttribute('aria-pressed', String(Object.keys(MODES)[i] === mode)));
    const genre = state.genres.get(session.genreId);
    const ready = genre && playableItems(genre).length > 0;
    startButton.disabled = !session.player || !ready;
    note.textContent = !session.player ? '挑戦する人を決めてください' : !ready ? 'ジャンルを選んでください' : `${session.player} さんが「${genre.name}」に${MODES[mode].label}挑戦`;
  }

  function start() {
    unlockAudio();
    addPlayer(session.player);
    go('game');
  }

  sync();
  render(
    h('section', { class: 'stack pick-player' }, h('h2', {}, '挑戦する人'),
      chips.length > 0 && h('div', { class: 'row' }, chips),
      h('div', { class: 'newcomer' }, field(chips.length ? 'ほかの人' : '名前', nameInput))),
    h('section', { class: 'stack' }, h('h2', {}, 'ジャンル'),
      tiles.length ? h('div', { class: 'floor' }, tiles) : h('div', { class: 'empty' },
        h('p', {}, 'ジャンルがまだありません。お題を登録すると画像を自動で集めます。'),
        button('ジャンルを作る', () => go('genreForm'), 'primary'))),
    tiles.length > 0 && h('section', { class: 'stack pick-mode' }, h('h2', {}, 'モード'), h('div', { class: 'modes' }, modes)),
    tiles.length > 0 && h('div', { class: 'startbar' }, note, startButton),
  );
}

function game() {
  if (!state.genres.has(session.genreId)) { // 他の人が削除した
    go('home');
    return toast('このジャンルは削除されました');
  }
  stopGame = runGame(app, {
    genre: state.genres.get(session.genreId),
    player: session.player,
    mode: modeOf(state.settings.mode),
    onFinish: (record) => go('result', record),
    onAbort: (message) => { go('home'); if (message) toast(message); },
  });
}

function result(r) {
  render(h('section', { class: `result ${r.cleared ? 'cleared' : ''}` },
    h('div', { class: 'headline' }, r.cleared ? 'クリア！' : '時間切れ'),
    h('h2', {}, `${r.player} さん「${r.genreName}」`),
    h('div', { class: 'num' }, r.correct, h('small', {}, ` 問正解 / ${r.asked}問出題`)),
    h('p', { class: 'dim' }, `${MODES[modeOf(r.mode)].label}　残り ${r.remaining.toFixed(1)}秒　× ${r.wrong}問　パス ${r.passed}問　全${r.total}問`),
    h('div', { class: 'row' },
      button('次の挑戦者へ', () => { session.player = ''; go('home'); }, 'primary'),
      button('同じ人でもう一度', () => { unlockAudio(); go('game'); }),
      button('ジャンルを変える', () => go('home')),
      button('履歴を見る', () => go('history')))));
}

// ---- ジャンル管理 ----

function genres() {
  render(
    h('div', { class: 'head' }, h('h1', {}, 'ジャンル'), button('ジャンルを作る', () => go('genreForm'), 'primary')),
    shareLine(),
    state.genres.size
      ? h('div', { class: 'list' }, genreList().map((g) => {
        const usable = playableItems(g).length;
        const bad = playableItems(g).filter((i) => isBroken(i.image.url)).length; // 確認済みの分だけ
        return h('div', {},
          h('div', {}, h('h2', {}, g.name), h('p', { class: 'dim' }, `お題 ${g.items.length}件 / 出題できる ${usable - bad}件${bad ? ` / 表示できない ${bad}件` : ''}${sharing && isLocalOnly(g) ? ' / この端末だけ' : ''}`)),
          h('div', { class: 'row' },
            sharing && isLocalOnly(g) && button('みんなに共有', () => { touchGenre(g); genres(); }, 'small primary'),
            button('お題と画像', () => go('genreImages', g.id), 'small', { 'aria-label': `${g.name}のお題と画像` }),
            button('遊ぶ', () => { session.genreId = g.id; go('home'); }, 'small primary', { disabled: !usable, 'aria-label': `${g.name}で遊ぶ` })));
      }))
      : h('div', { class: 'empty' }, 'まだ登録がありません。'),
  );
}

function askUser() {
  const user = session.player || prompt('操作する人の名前を入力してください（更新履歴に残ります）')?.trim().slice(0, 30);
  return user || null;
}

function genreForm(id) {
  const g = state.genres.get(id);
  const initial = g?.items.map((i) => i.name) ?? [];
  const name = h('input', { value: g?.name ?? '', maxlength: 60, required: true, placeholder: '例: ちいかわ' });
  const hint = h('input', { value: g?.hint ?? '', maxlength: 100, placeholder: '例: 漫画 キャラクター' });
  const items = h('textarea', { placeholder: 'ハチワレ\nうさぎ\nモモンガ' }, g ? g.items.map((i) => i.name).join('\n') : '');
  const user = h('input', { value: session.player, maxlength: 30, required: true, list: 'players' });
  const count = h('span', { class: 'dim' });
  const updateCount = () => { count.textContent = `${parseItems(items.value).length}件（重複と空行は除きます）`; };
  items.addEventListener('input', updateCount);
  updateCount();

  function submit(e) {
    e.preventDefault();
    const data = { id, name: name.value.trim(), hint: hint.value.trim(), itemNames: parseItems(items.value), user: user.value.trim() };
    if (!data.name || !data.user) return toast('ジャンル名と登録者名を入力してください');
    if (!data.itemNames.length) return toast('お題を1件以上入力してください');
    if (genreNameTaken(data.name, id)) return toast('同じ名前のジャンルがすでにあります');
    // 編集中に他の人が追加したお題を消さない
    const added = g?.items.map((i) => i.name).filter((n) => !initial.includes(n)) ?? [];
    data.itemNames = parseItems([...data.itemNames, ...added].join('\n'));
    const contextChanged = g && (g.name !== data.name || g.hint !== data.hint);
    const genre = saveGenre(data);
    go('genreImages', genre.id);
    fetchImages(genre, genre.items.filter((i) => !i.image || (i.review && contextChanged)));
  }

  function remove() {
    const user = askUser();
    if (!user || !confirm(`「${g.name}」を${sharing && !isLocalOnly(g) ? '全員の画面から' : ''}削除しますか？プレイ履歴は残ります。`)) return;
    if (state.genres.has(id)) deleteGenre(g, user); // 確認中に他の人が削除していることもある
    go('genres');
  }

  render(
    h('h1', {}, g ? 'ジャンルを編集' : 'ジャンルを作る'),
    h('form', { class: 'stack', style: 'gap:18px', onsubmit: submit },
      field('ジャンル名', name),
      field('検索の補足ワード（任意）', hint, 'ジャンル名と一緒に検索します。「世界の建物」なら「建築」のように、お題の説明文に出てきそうな語が効果的です。'),
      h('div', { class: 'stack' }, field('お題（1行に1つ）', items, g && '名前を直すときは「お題と画像」の画面で、お題ごとの「編集」を使うと、画像と難易度が残ります。'), count),
      field('登録者名', user, 'この端末の更新履歴に残ります。'),
      sharing && h('p', { class: 'dim' }, '保存すると、ジャンル名・お題・画像が、このアプリを開いた全員に表示されます。'),
      h('datalist', { id: 'players' }, state.players.map((p) => h('option', { value: p }))),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', type: 'submit' }, '保存して画像を取得'),
        button('キャンセル', () => (g ? go('genreImages', id) : go('genres'))))),
    g && h('section', { class: 'stack dangerzone' },
      h('h2', {}, 'ジャンルを削除'),
      h('p', {}, sharing && !isLocalOnly(g) ? '全員の画面から消えます。プレイ履歴は残ります。' : 'この端末から消えます。プレイ履歴は残ります。'),
      button('このジャンルを削除', remove, 'danger')),
  );
}

async function fetchImages(genre, targets) {
  if (!targets.length || jobs.has(genre.id)) return;
  const job = { done: 0, total: targets.length };
  jobs.set(genre.id, job);
  const refresh = () => { if (current.view === 'genreImages' && current.arg === genre.id) genreImages(genre.id); };
  const errors = new Set();
  refresh();
  try {
    await mapLimit(targets, 2, async (item) => {
      const found = await findImage(genre, item.name, state.settings);
      found.errors.forEach((e) => errors.add(e));
      if (found.image) {
        item.image = found.image;
        item.review = !found.image.confident;
        item.candidates = found.candidates;
        touchGenre(genre, item);
      }
      job.done++;
      refresh();
    });
  } finally {
    jobs.delete(genre.id);
    refresh();
  }
  if (errors.size) toast([...errors].join(' / '));
}

function genreImages(id) {
  const g = state.genres.get(id);
  if (!g) return go('genres');
  const job = jobs.get(id);
  const review = g.items.filter((i) => i.image && i.review);
  const missing = g.items.filter((i) => !i.image);
  const isBad = (item) => !!item.image && isBroken(item.image.url);
  const summary = h('p', { role: 'status' });
  const brokenNote = h('div', { class: 'stack notice' });
  const brokenText = h('p');
  const filter = button('', () => { brokenOnly = brokenOnly === id ? null : id; showChecks(); }, 'small');
  brokenNote.append(brokenText, h('div', {}, filter));

  const cards = g.items.map((item) => {
    const thumb = h('button', { type: 'button', class: 'thumb', 'aria-label': `${item.name}を編集`, onclick: () => openPicker(g, item) });
    const tag = h('span', { class: 'tag' });
    const el = h('div', { class: 'card' }, thumb, h('strong', {}, item.name), tag,
      levelSelect(item, `${item.name}の難易度`, (level) => { item.level = level; touchGenre(g, item); }),
      item.image && item.review && button('この画像でOK', () => { item.review = false; touchGenre(g, item); genreImages(id); }, 'small primary'),
      button('編集', () => openPicker(g, item), 'small', { 'aria-label': `${item.name}の名前・難易度・画像を編集` }));
    return { item, el, thumb, tag, shown: null };
  });
  const container = h('div', { class: 'cards' }, cards.map((c) => c.el));

  // 画像の確認が進むたびに呼ばれる。選択中の難易度などを邪魔しないよう、変わった所だけ書き換える
  function showChecks() {
    for (const c of cards) {
      const status = !c.item.image ? 'none' : isBad(c.item) ? 'broken' : c.item.review ? 'review' : 'ok';
      if (c.shown === status) continue;
      c.shown = status;
      c.el.className = `card ${status}`;
      c.thumb.replaceChildren({ none: '画像なし', broken: '表示できません' }[status] ?? picture(c.item.image.url, c.item.name));
      c.tag.textContent = { none: '出題されません', broken: 'この端末では出題されません', review: '要確認', ok: '' }[status];
      c.tag.hidden = status === 'ok';
    }
    const bad = g.items.filter(isBad).length;
    if (!bad && brokenOnly === id) brokenOnly = null;
    container.classList.toggle('only-broken', brokenOnly === id);
    summary.textContent = job
      ? `画像を取得しています… ${job.done} / ${job.total}`
      : [`出題できる ${playableItems(g).filter((i) => !isBad(i)).length}件`, bad && `表示できない ${bad}件`,
        `要確認 ${review.length}件`, `画像なし ${missing.length}件`].filter(Boolean).join(' / ');
    brokenNote.hidden = !bad;
    brokenText.textContent = `${bad}件の画像を、この端末で表示できません。ほかの端末でも表示できなければ、別の画像に差し替えてください。`;
    filter.textContent = brokenOnly === id ? 'すべてのお題を見る' : '表示できないお題だけを見る';
  }
  updateChecks = showChecks;
  showChecks();
  if (!job) checkImages(g.items.filter((i) => i.image).map((i) => i.image.url), () => updateChecks());
  render(
    h('div', { class: 'head' }, h('h1', {}, g.name),
      h('div', { class: 'row' },
        button('ジャンルを編集', () => go('genreForm', id)),
        button('遊ぶ', () => { session.genreId = id; go('home'); }, 'primary', { disabled: !playableItems(g).length }))),
    h('div', { class: 'stack' },
      summary, brokenNote,
      h('p', { class: 'dim' }, '難易度を上げるほど、45秒の間に出題されにくくなります。'),
      review.length > 0 && h('p', { class: 'dim' }, '要確認の画像は、ジャンルとの関連を自動で確認できなかったものです。「この画像でOK」を押すまで出題されません。'),
      h('div', { class: 'row' },
        review.length > 0 && button(`要確認をすべてOKにする（${review.length}件）`, () => {
          review.forEach((i) => { i.review = false; });
          touchGenre(g, ...review);
          genreImages(id);
        }, 'small'),
        missing.length > 0 && button('画像なしを再検索', () => fetchImages(g, missing), 'small', { disabled: !!job }),
        button('全件を検索し直す', () => {
          if (confirm('手動で選んだ画像も含めて、すべて検索し直します。よろしいですか？')) fetchImages(g, g.items);
        }, 'small', { disabled: !!job }))),
    container,
  );
}

const levelSelect = (item, label, onchange) => h('select', { class: 'level', 'aria-label': label, onchange: (e) => onchange?.(e.target.value) },
  Object.entries(LEVELS).map(([id, { label: text }]) => h('option', { value: id, selected: id === levelOf(item) }, text)));

function openPicker(genre, item) {
  const name = h('input', { value: item.name, maxlength: 200, required: true, oninput: syncQuery });
  const level = levelSelect(item, '難易度');
  const typedName = () => parseItems(name.value)[0] ?? '';
  let autoQuery = buildQuery(genre, item.name);
  const query = h('input', { value: autoQuery, 'aria-label': '検索語' });
  const provider = h('select', { 'aria-label': '検索先' },
    Object.entries(PROVIDERS).map(([id, label]) => h('option', { value: id, selected: id === state.settings.provider }, label)));
  const url = h('input', { type: 'url', placeholder: 'https://…', 'aria-label': '画像のURL' });
  const message = h('p', { class: 'dim', role: 'status' });
  const grid = h('div', { class: 'cards' });
  const dialog = h('dialog', { onclose: () => dialog.remove() });

  // 検索語を自分で書き換えていなければ、名前の変更に合わせる
  function syncQuery() {
    const next = buildQuery(genre, typedName());
    if (query.value === autoQuery) query.value = next;
    autoQuery = next;
  }

  /** 名前と難易度を反映する。問題があれば何も変えずに false を返す。 */
  function applyDetails() {
    const value = typedName();
    const taken = genre.items.some((i) => i !== item && parseItems(`${i.name}\n${value}`).length === 1);
    if (!value || taken) {
      toast(value ? '同じ名前のお題がすでにあります' : '名前を入力してください');
      message.textContent = value ? '同じ名前のお題がすでにあります。' : '名前を入力してください。';
      name.focus();
      return false;
    }
    item.name = value;
    item.level = level.value;
    return true;
  }

  function finish() {
    touchGenre(genre, item);
    dialog.close();
    if (current.view === 'genreImages') genreImages(genre.id);
  }

  function saveDetails(e) {
    e.preventDefault();
    if (applyDetails()) finish();
  }

  function apply(image) {
    if (!applyDetails()) return;
    item.image = image && { url: image.url, label: image.label, source: image.source };
    item.review = false;
    finish();
  }

  function showCandidates(list) {
    item.candidates = list;
    grid.replaceChildren(...list.map((c) => {
      const card = h('div', { class: 'card' },
        h('button', { type: 'button', class: 'thumb', 'aria-label': `${c.label}を使う`, onclick: () => apply(c) }, picture(c.url, c.label)),
        h('span', { class: 'tag' }, c.label.slice(0, 60)));
      card.querySelector('img').addEventListener('error', () => card.remove());
      return card;
    }));
  }

  async function search(e) {
    e.preventDefault();
    message.textContent = '検索しています…';
    const { candidates, errors } = await searchImages(genre, typedName() || item.name, {
      ...state.settings, provider: provider.value, customQuery: query.value.trim(),
    });
    showCandidates(candidates);
    message.textContent = [candidates.length ? '使う画像を選んでください。' : '画像が見つかりませんでした。', ...errors].join(' ');
  }

  async function useUrl(e) {
    e.preventDefault();
    const value = url.value.trim();
    if (!/^https?:\/\//.test(value) || !(await loadImage(value))) {
      message.textContent = 'このURLの画像は表示できませんでした。';
      return;
    }
    apply({ url: value, label: 'URL指定', source: 'url' });
  }

  async function useFile(e) {
    if (!e.target.files[0]) return;
    try {
      apply({ url: await fileToDataUrl(e.target.files[0]), label: 'アップロード', source: 'upload' });
    } catch (err) {
      message.textContent = err.message;
    }
  }

  dialog.append(h('div', { class: 'stack', style: 'gap:16px' },
    h('div', { class: 'head' }, h('h2', {}, `「${item.name}」を編集`), button('保存せず閉じる', () => dialog.close(), 'small')),
    h('form', { class: 'stack', onsubmit: saveDetails },
      field('名前（答え）', name),
      field('難易度', level, '難しいものほど、45秒の間に出題されにくくなります。'),
      h('div', {}, h('button', { class: 'btn primary', type: 'submit' }, '名前と難易度を保存'))),
    h('h3', {}, '画像を差し替える'),
    h('form', { class: 'row', onsubmit: search }, query, provider, h('button', { class: 'btn primary', type: 'submit' }, '検索')),
    item.image && isBroken(item.image.url) && h('p', { class: 'error' }, '今の画像は、この端末で表示できません。'),
    message, grid,
    h('form', { class: 'row', onsubmit: useUrl }, url, h('button', { class: 'btn', type: 'submit' }, 'URLの画像を使う')),
    field('手元の画像を使う', h('input', { type: 'file', accept: 'image/*', onchange: useFile })),
    item.image && h('div', {}, button('画像を外す（出題しない）', () => apply(null), 'small danger'))));
  if (item.candidates?.length) {
    message.textContent = '前回の検索候補です。';
    showCandidates(item.candidates);
  }
  document.body.append(dialog);
  dialog.showModal();
}

// ---- 履歴 ----

const table = (heads, rows) => (rows.length
  ? h('div', { class: 'table' }, h('table', {},
    h('thead', {}, h('tr', {}, heads.map((t) => h('th', {}, t)))),
    h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c, i) => h('td', { class: i === 1 || i === 2 ? 'wrap' : '' }, String(c))))))))
  : h('div', { class: 'empty' }, 'まだ記録がありません。'));

const newestFirst = (list) => [...list].sort((a, b) => b.at.localeCompare(a.at));

function history(filter = { player: '', genre: '' }) {
  const unique = (key) => [...new Set(state.plays.map((p) => p[key]))].sort((a, b) => a.localeCompare(b, 'ja'));
  const select = (key, all, options) => h('select', { 'aria-label': all, onchange: (e) => history({ ...filter, [key]: e.target.value }) },
    h('option', { value: '' }, all), options.map((o) => h('option', { value: o, selected: o === filter[key] }, o)));
  const plays = newestFirst(state.plays).filter((p) =>
    (!filter.player || p.player === filter.player) && (!filter.genre || p.genreName === filter.genre));
  render(
    h('h1', {}, '履歴'),
    h('section', { class: 'stack' }, h('h2', {}, 'プレイ履歴'),
      state.plays.length > 0 && h('div', { class: 'row' },
        select('player', 'すべてのプレイヤー', unique('player')), select('genre', 'すべてのジャンル', unique('genreName'))),
      table(['日時', 'プレイヤー', 'ジャンル', 'モード', '正解', '出題', '結果', '残り時間'], plays.map((p) => [
        formatDate(p.at), p.player, p.genreName, MODES[p.mode]?.label ?? '', p.correct, `${p.asked} / ${p.total}`, p.cleared ? 'クリア' : '時間切れ', `${p.remaining.toFixed(1)}秒`]))),
    h('section', { class: 'stack' }, h('h2', {}, 'ジャンルの追加・更新履歴'),
      table(['日時', 'ユーザー', 'ジャンル', '操作', 'お題数'], newestFirst(state.genreLog).map((r) => [
        formatDate(r.at), r.user, r.genreName, r.action, r.itemCount]))),
  );
}

// ---- 設定 ----

let hideKey = () => {};
// 別のタブやアプリに切り替えたときも、表示中のAPIキーを伏せ字に戻す
document.addEventListener('visibilitychange', () => { if (document.hidden) hideKey(); });

function settings() {
  const provider = h('select', { onchange: () => { updateSettings({ provider: provider.value }); toast('保存しました'); } },
    Object.entries(PROVIDERS).map(([id, label]) => h('option', { value: id, selected: id === state.settings.provider }, label)));
  // type=password だとブラウザが別サイトのパスワードを自動入力することがあるため、CSSで伏せ字にする
  const key = h('input', {
    class: 'secret', 'aria-label': 'Tavily APIキー', value: state.settings.tavilyKey, placeholder: 'tvly-…', name: 'tavily-key',
    autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'data-1p-ignore': true, 'data-lpignore': 'true',
  });
  // 目のボタン。画面を開くたびに作り直すため、ほかの画面から戻ると必ず伏せ字になる
  const eye = h('button', { type: 'button', class: 'eye', onclick: () => showKey(key.classList.contains('secret')) });
  function showKey(visible) {
    key.classList.toggle('secret', !visible);
    const label = visible ? 'APIキーを隠す' : 'APIキーを表示する';
    eye.setAttribute('aria-label', label);
    eye.title = label;
    eye.replaceChildren(eyeIcon(visible));
  }
  showKey(false);
  hideKey = () => showKey(false);
  const keyStatus = h('p', { class: 'dim', role: 'status' });
  const keyButton = h('button', { class: 'btn', type: 'submit' }, '確認して保存');
  const tail = () => `末尾 ${state.settings.tavilyKey.slice(-4)}`;
  keyStatus.textContent = state.settings.tavilyKey ? `保存済み（${tail()}）` : '未設定';

  async function saveKey(e) {
    e.preventDefault();
    if (!key.value.trim()) {
      updateSettings({ tavilyKey: '' });
      keyStatus.textContent = 'キーを削除しました。';
      return;
    }
    const value = cleanTavilyKey(key.value);
    if (!value) {
      keyStatus.textContent = 'Tavilyのキーは「tvly-」で始まります。入力内容を確認してください。';
      return;
    }
    keyButton.disabled = true;
    keyStatus.textContent = 'Tavilyに確認しています…';
    let note = 'Tavilyで使えることを確認し、保存しました';
    try {
      await checkTavilyKey(value);
    } catch (err) {
      if (err.rejected) {
        keyStatus.textContent = 'Tavilyがこのキーを受け付けなかったため、保存していません。Tavilyの管理画面で「tvly-」から末尾までコピーし直してください。';
        return;
      }
      note = `保存しましたが、使えるかは確認できていません（${err.message}）`;
    } finally {
      keyButton.disabled = false;
    }
    key.value = value;
    updateSettings({ tavilyKey: value });
    keyStatus.textContent = `${note}（${tail()}）`;
  }

  async function load(e) {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const n = importData(JSON.parse(await file.text()));
      settings();
      toast(`ジャンル${n.genres}件、プレイ履歴${n.plays}件を取り込みました`);
    } catch (err) {
      toast(err instanceof SyntaxError ? 'JSONとして読み込めないファイルです' : err.message);
    }
  }

  render(
    h('h1', {}, '設定'),
    h('section', { class: 'stack' }, h('h2', {}, '画像検索'),
      field('検索先', provider, '自動では、APIキーがあればTavilyを使い、見つからないときにWikipediaなどで補います。'),
      h('form', { class: 'stack', onsubmit: saveKey },
        field('Tavily APIキー', h('div', { class: 'with-eye' }, key, eye), 'このブラウザに暗号化せず保存し、Tavilyにだけ送信します。書き出しファイルには含めません。共用の端末では使用後に空にして保存してください。'),
        keyStatus, h('div', {}, keyButton))),
    h('section', { class: 'stack' }, h('h2', {}, 'プレイヤー'),
      state.players.length ? h('div', { class: 'row' }, state.players.map((p) =>
        button(`${p}　×`, () => { removePlayer(p); settings(); }, 'small', { 'aria-label': `${p}を選択肢から外す` })))
        : h('p', { class: 'dim' }, 'まだ登録がありません。'),
      h('p', { class: 'dim' }, '選択肢から外しても履歴は残ります。')),
    h('section', { class: 'stack' }, h('h2', {}, 'データ'),
      shareLine(),
      h('p', { class: 'dim' }, sharing
        ? 'ジャンルは全員で共有されます。プレイ履歴・プレイヤー名・更新履歴・APIキーは、この端末だけに保存されます。'
        : 'データはこのブラウザの中だけに保存されます。別の端末へ移すときは書き出して読み込んでください。'),
      h('div', { class: 'row' },
        button('すべて書き出す', () => download('floor-quiz-backup.json', exportAll())),
        button('リポジトリ用 genres.json を書き出す', () => download('genres.json', exportGenres()))),
      field('ファイルから取り込む', h('input', { type: 'file', accept: '.json,application/json', onchange: load }), '今あるデータは消さずに追加します。')),
  );
}

// ---- 使い方 ----

function help() {
  const steps = (...texts) => h('ol', {}, texts.map((t) => h('li', {}, t)));
  const notes = (...texts) => h('ul', {}, texts.filter(Boolean).map((t) => h('li', {}, t)));
  const terms = (kind, ...rows) => h('dl', { class: kind }, rows.map(([cls, term, text]) => [h('dt', { class: cls }, term), h('dd', {}, text)]));
  render(
    h('h1', {}, '使い方'),
    h('section', { class: 'stack guide' }, h('h2', {}, 'ゲームで遊ぶとき'),
      h('p', {}, '画像を見て答える45秒のクイズです。挑戦する人が声に出して答え、進行役がボタンを押します。'),
      steps(
        '「プレイ」で、挑戦する人、ジャンル、モードを選びます。',
        '「スタート」を押すと、3秒のカウントダウンのあとに始まります。',
        '進行役は、答えに合わせて次のボタンを押します。'),
      terms('buttons',
        ['ok', '◯ 正解', '次の画像へ進みます。答えの出方はモードによって違います。（キーボードはO）'],
        ['ng', '× 不正解', '同じ画像のまま、もう一度答えられます。（キーボードはX）'],
        ['ps', 'パス', '画像の下に答えを3秒間出してから、次の画像へ進みます。（キーボードはP）']),
      h('h3', {}, 'モード'),
      terms('states', ...Object.values(MODES).map((m) => ['', m.label, m.text])),
      h('h3', {}, 'ルール'),
      notes(
        '45秒のタイマーは、不正解のときも、パスの答えが出ている間も止まりません。残り10秒で時間の表示が赤くなります。',
        '時間内にすべてのお題を出し切るとクリアです。パスしたお題も出し切った数に入ります。',
        '不正解は問題ごとに数えます。同じ問題で×を何度押しても1問です。そのあと正解すると、正解にも数えます。',
        '「中断」を押したゲームは、履歴に残りません。'),
      h('div', {}, button('プレイ画面へ', () => go('home'), 'primary'))),
    h('section', { class: 'stack guide' }, h('h2', {}, 'ジャンルを作るとき'),
      steps(
        '「ジャンル」の「ジャンルを作る」を押します。',
        'ジャンル名、お題（1行に1つ）、登録者名を入力します。お題の名前が、そのままクイズの答えになります。',
        '「保存して画像を取得」を押すと、画像を自動で探します。お題が多いと数分かかることがあります。',
        '「お題と画像」の画面で、お題に合った画像か確かめます。違っていたら「編集」で差し替えます。',
        '「編集」では、お題の名前と難易度も変えられます。'),
      h('h3', {}, 'お題に出る表示'),
      terms('states',
        ['', '要確認', 'ジャンルに合う画像か、自動では確かめられなかったものです。合っていれば「この画像でOK」を押すと出題されます。'],
        ['', '画像なし', '画像が見つからなかったものです。出題されません。「画像なしを再検索」か「編集」で画像を選びます。'],
        ['', '表示できません', '今使っている端末では表示できない画像です。その端末では出題されません。']),
      h('h3', {}, '知っておくこと'),
      notes(
        '難易度を「むずかしい」にするほど、45秒の間に出題されにくくなります。',
        '「設定」でTavilyのAPIキーを登録すると、キャラクターや商品の画像も見つかりやすくなります。なくてもWikipediaなどから探せます。',
        sharing && '作ったジャンルや変更した内容は、このアプリを開いた全員に反映されます。',
        sharing && '削除すると全員の画面から消えます。「設定」の「すべて書き出す」で、控えを保存できます。'),
      h('div', {}, button('ジャンルを作る', () => go('genreForm'), 'primary'))),
  );
}

// ---- 起動 ----

const mute = document.getElementById('mute');
function syncMute() {
  const { muted } = state.settings;
  mute.textContent = muted ? '音 オフ' : '音 オン';
  mute.setAttribute('aria-label', muted ? '効果音をオンにする' : '効果音を消す');
  setMuted(muted);
}
mute.addEventListener('click', () => {
  updateSettings({ muted: !state.settings.muted });
  syncMute();
  unlockAudio();
  play('count');
  mute.blur();
});
document.getElementById('brand').addEventListener('click', () => go('home'));

if (sharing) store.onPending(() => {}); // 共有の開始前に生じた変更も未送信として記録する
await openStore((e) => {
  console.error(e);
  toast(e?.name === 'QuotaExceededError' ? '保存容量が足りません。画像を減らしてください' : 'データを保存できません。閉じると今回の変更は失われます');
});
syncMute();
go('home');
if (sharing) startSharing({ url: DATABASE_URL, store, onChange: refreshSoon, onStatus: onShareStatus });

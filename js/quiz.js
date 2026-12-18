// クイズの種類と、1行1問の書式。DOMに触れない。
//   お題 = { name: 答え, text: 問題文 }。画像クイズは text を持たない。穴埋めの text は【】付きの元の文。
const MAX_TEXT = 500;
const MAX_NAME = 200;
const BLANK = /【([^【】]*)】/g;

export const TYPES = {
  image: {
    label: '画像', text: '画像を見て答えます。画像は自動で集めます。', noun: 'お題',
    items: 'お題（1行に1つ）', placeholder: 'ハチワレ\nうさぎ\nモモンガ', help: '',
  },
  cloze: {
    label: '穴埋め', text: '文章の空いたところを答えます。', noun: '問題文',
    items: '問題（1行に1問）', placeholder: '日本で一番高い山は【富士山】です\n【徳川家康】が開いたのは【江戸】幕府',
    help: '答えになる部分を【】で囲みます。2つ以上囲むと、全部言えたら正解です。',
  },
  reading: {
    label: '読み方', text: '漢字や地名の読み方を答えます。', noun: '問題の文字',
    items: '問題と読み方（1行に1問）', placeholder: '海豚　いるか\n放出　はなてん',
    help: '「問題　読み方」のように空白で区切ります。Excelの2列をそのまま貼り付けることもできます。',
  },
};
export const typeOf = (genre) => (Object.hasOwn(TYPES, genre?.type ?? '') ? genre.type : 'image');

const normalize = (s) => s.normalize('NFKC').toLowerCase();

export function parseItems(text) {
  const seen = new Set();
  return text.split(/\r?\n/).map((s) => s.trim()).filter((s) => {
    const key = normalize(s);
    return s && !seen.has(key) && seen.add(key);
  });
}

/** 出題画面に出す文字。穴埋めは答えを隠す。 */
export const questionText = (type, item) => (type === 'cloze' ? (item.text ?? '').replace(BLANK, '【　？　】') : item.text ?? '');

/** 同じ問題かどうかを見分ける値。画像は答え、文字のクイズは問題で見分ける（違う漢字が同じ読み方でもよい）。 */
export const itemKey = (type, item) => normalize(type === 'image' ? item.name : questionText(type, item));

/** 編集欄に戻すときの1行。 */
export const toLine = (type, item) => ({ image: item.name, cloze: item.text ?? '', reading: `${item.text ?? ''}\t${item.name}` })[type];

function clozeEntry(text) {
  const answers = [...text.matchAll(BLANK)].map((m) => m[1].trim());
  const rest = text.replace(BLANK, '');
  if (/[【】]/.test(rest)) return { error: '【と】の組み合わせが正しくありません' };
  if (!answers.length) return { error: '答えを【】で囲んでください' };
  if (answers.includes('')) return { error: '【】の中に答えを書いてください' };
  if (!rest.trim()) return { error: '【】の外にも文章が必要です' };
  return { entry: { text, name: answers.join(' / ') } };
}

/** 1問分の入力を { entry } か { error } にする。 */
export function makeEntry(type, { text = '', name = '' }) {
  const [t, n] = [text.trim(), name.trim()];
  let result;
  if (type === 'cloze') result = clozeEntry(t);
  else if (type === 'reading') result = t && n ? { entry: { text: t, name: n } } : { error: '問題と読み方の両方を書いてください' };
  else result = n ? { entry: { name: n } } : { error: '名前を入力してください' };
  const { entry } = result;
  if (entry && ((entry.text?.length ?? 0) > MAX_TEXT || entry.name.length > MAX_NAME)) return { error: '長すぎます' };
  return result;
}

function parseLine(type, line) {
  if (type !== 'reading') return makeEntry(type, { text: line, name: line });
  const [, text, name] = line.match(/^([^\t]+)\t+(.+)$/) ?? line.match(/^(.+?)(?:\s*[,，、=＝]\s*|\s+)(.+)$/) ?? [];
  return makeEntry(type, { text, name });
}

/** 入力欄の全体。空行と重複は除く。errors の line は、入力欄での行番号。 */
export function parseEntries(type, input) {
  const entries = [];
  const errors = [];
  const seen = new Set();
  let duplicates = 0;
  input.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const { entry, error } = parseLine(type, line);
    if (error) { errors.push({ line: i + 1, text: line, message: error }); return; }
    const key = itemKey(type, entry);
    if (seen.has(key)) { duplicates++; return; }
    seen.add(key);
    entries.push(entry);
  });
  return { entries, errors, duplicates };
}

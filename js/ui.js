// DOM生成の小道具。文字列は必ずテキストノードになるため、入力値がHTMLとして解釈されない。
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key === 'value') el.value = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

export const button = (label, onclick, cls = '', props = {}) =>
  h('button', { type: 'button', class: `btn ${cls}`, onclick, ...props }, label);

export const field = (label, control, help) =>
  h('label', { class: 'field' }, label, control, help && h('span', { class: 'dim' }, help));

export const picture = (url, alt) => h('img', { src: url, alt, referrerpolicy: 'no-referrer', loading: 'lazy' });

let toastTimer;
export function toast(message) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), 4000);
}

export const formatDate = (iso) => new Date(iso).toLocaleString('ja-JP', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

export function download(name, data) {
  const url = URL.createObjectURL(new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: 'application/json' }));
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

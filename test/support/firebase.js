// firebase/database.rules.json をそのまま評価する、メモリ上の共有データベース（テスト用の簡易版）。
import { readFileSync } from 'node:fs';

const { rules } = JSON.parse(readFileSync(new URL('../../firebase/database.rules.json', import.meta.url), 'utf8'));
// eslint-disable-next-line no-extend-native
Object.defineProperty(String.prototype, 'matches', { value(re) { return re.test(this); } });

const split = (path) => path.split('/').filter(Boolean);
const read = (tree, keys) => keys.reduce((o, k) => (o && typeof o === 'object' && Object.hasOwn(o, k) ? o[k] : null), tree) ?? null;

class Snapshot {
  constructor(tree, keys) { this.tree = tree; this.keys = keys; }
  val() { return read(this.tree, this.keys); }
  child(path) { if (typeof path !== 'string') throw new TypeError('child'); return new Snapshot(this.tree, [...this.keys, ...split(path)]); }
  parent() { if (!this.keys.length) throw new Error('rootの親はない'); return new Snapshot(this.tree, this.keys.slice(0, -1)); }
  exists() { return this.val() !== null; }
  hasChildren(names) { return names.every((n) => this.child(n).exists()); }
  isString() { return typeof this.val() === 'string'; }
  isNumber() { return typeof this.val() === 'number'; }
  isBoolean() { return typeof this.val() === 'boolean'; }
}

function assign(tree, keys, value) {
  const parents = [tree];
  for (const k of keys.slice(0, -1)) parents.push(parents.at(-1)[k] ??= {});
  if (value === null) delete parents.at(-1)[keys.at(-1)]; else parents.at(-1)[keys.at(-1)] = value;
  for (let i = parents.length - 1; i > 0; i--) if (!Object.keys(parents[i]).length) delete parents[i - 1][keys[i - 1]];
}

const resolve = (value, now) => {
  if (value === undefined) throw new Error('undefined は書き込めない');
  if (value === null || typeof value !== 'object') return value;
  if (value['.sv'] === 'timestamp') return now;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolve(v, now)]));
};

export function fakeDatabase(initial = {}) {
  const server = { data: structuredClone(initial), online: true, patches: 0, clock: () => Date.now() };
  const watchers = new Set();

  function evaluate(rule, vars, context) {
    if (typeof rule === 'boolean') return rule;
    const scope = { ...context, ...vars };
    try { return new Function(...Object.keys(scope), `return (${rule});`)(...Object.values(scope)) === true; } catch { return false; } // 実物と同じく、評価できない式は拒否
  }

  /** 経路上の規則を順に返す。 */
  function* along(keys) {
    let node = rules;
    const vars = {};
    yield { node, vars, depth: 0 };
    for (const [i, k] of keys.entries()) {
      const wild = Object.keys(node).find((n) => n.startsWith('$'));
      if (Object.hasOwn(node, k)) node = node[k];
      else if (wild) { vars[wild] = k; node = node[wild]; } else return;
      yield { node, vars: { ...vars }, depth: i + 1 };
    }
  }

  const contextAt = (keys, auth, next, now) => ({
    auth, now, root: new Snapshot(server.data, []), data: new Snapshot(server.data, keys), newData: new Snapshot(next, keys),
  });

  function readable(keys, auth) {
    return [...along(keys)].some(({ node, vars, depth }) => node['.read'] !== undefined
      && evaluate(node['.read'], vars, contextAt(keys.slice(0, depth), auth, server.data, server.clock())));
  }

  function valid(keys, auth, next, now) {
    const value = read(next, keys);
    if (value === null) return true;
    const steps = [...along(keys)];
    const own = steps.find((s) => s.depth === keys.length);
    if (own?.node['.validate'] !== undefined && !evaluate(own.node['.validate'], own.vars, contextAt(keys, auth, next, now))) return false;
    return typeof value !== 'object' || Object.keys(value).every((k) => valid([...keys, k], auth, next, now));
  }

  const denied = () => Object.assign(new Error('PERMISSION_DENIED'), { denied: true });

  server.get = (path, uid) => {
    if (!server.online) throw new Error('offline');
    const keys = split(path);
    if (!readable(keys, uid ? { uid } : null)) throw denied();
    return structuredClone(read(server.data, keys));
  };

  server.update = (patch, uid) => {
    if (!server.online) throw new Error('offline');
    server.patches++;
    const now = server.clock();
    const auth = uid ? { uid } : null;
    const next = structuredClone(server.data);
    for (const [path, value] of Object.entries(patch)) assign(next, split(path), resolve(value, now));
    for (const path of Object.keys(patch)) {
      const keys = split(path);
      const writable = [...along(keys)].some(({ node, vars, depth }) => node['.write'] !== undefined
        && evaluate(node['.write'], vars, contextAt(keys.slice(0, depth), auth, next, now)));
      if (!writable || !valid(keys, auth, next, now)) throw denied();
    }
    server.data = next;
    watchers.forEach((w) => w());
  };

  server.watch = (path, uid, onValue) => {
    const notify = () => { if (server.online) onValue(server.get(path, uid)); };
    watchers.add(notify);
    notify();
    return () => watchers.delete(notify);
  };

  /** cloud.js と同じ形の接続。 */
  server.remote = (uid, name = uid) => {
    if (uid && !server.data.users?.[uid]) server.update({ [`users/${uid}`]: { name, key: name.toLowerCase() }, [`names/${name.toLowerCase()}`]: uid }, uid);
    const remote = {
      uid,
      user: () => (remote.uid ? { uid: remote.uid, name, admin: server.data.admins?.[remote.uid] === true } : null),
      get creators() { return server.data.creators ?? {}; },
      get: async (path) => server.get(path, remote.uid),
      update: async (patch) => server.update(patch, remote.uid),
      now: () => server.clock(),
      watchIndex: (onValue) => server.watch('index', uid, (v) => onValue(v ?? {})),
      watchConnection: (onValue) => onValue(true),
    };
    return remote;
  };
  return server;
}

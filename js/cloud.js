// Firebase（ログインと共有データベース）との接続。通信は1台につき1本にまとまる。
//   users/{uid} = { name, key }   names/{key} = uid    1アカウント1名前。重複はルールで拒否される
//   creators/{ジャンル} = uid      admins/{uid} = true   管理者はコンソールでだけ設定できる
import { cleanUserName, userNameKey } from './store.js';

const SDK = 'https://www.gstatic.com/firebasejs/13.5.1/';
export const SERVER_TIME = { '.sv': 'timestamp' };

/** account.status: loading / unavailable / out / unnamed（名前が未登録） / in */
export async function connectCloud(config, { onAccount, onPeople }) {
  const [{ initializeApp }, db, auth] = await Promise.all(
    ['app', 'database', 'auth'].map((m) => import(`${SDK}firebase-${m}.js`)));
  const app = initializeApp(config);
  const database = db.getDatabase(app);
  const at = (path) => db.ref(database, path);
  const login = config.apiKey ? auth.getAuth(app) : null;
  const provider = new auth.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });

  const cloud = { account: { status: 'loading' }, users: {}, creators: {}, index: {} };
  const loaded = { auth: !login, users: false, creators: false, admin: false };
  let authUser = null;
  let admin = false;
  let offset = 0;
  let stopAdmin = () => {};

  const convert = (e) => Object.assign(new Error(e.message), { denied: /permission.denied/i.test(`${e.code} ${e.message}`) });

  function update() {
    const me = authUser && cloud.users[authUser.uid];
    const ready = loaded.auth && loaded.users && loaded.creators && (!authUser || loaded.admin);
    const next = !login ? { status: 'unavailable' } : !ready ? { status: 'loading' } : !authUser ? { status: 'out' }
      : !me ? { status: 'unnamed', uid: authUser.uid } : { status: 'in', uid: authUser.uid, name: me.name, key: me.key, admin };
    if (JSON.stringify(next) === JSON.stringify(cloud.account)) return;
    const before = cloud.account;
    cloud.account = next;
    onAccount(next, before);
  }

  cloud.watch = (path, limit, onValue, onError = () => onValue(null)) => {
    const target = limit ? db.query(at(path), db.orderByChild('at'), db.limitToLast(limit)) : at(path);
    return db.onValue(target, (s) => onValue(s.val()), (e) => onError(convert(e)));
  };
  cloud.get = async (path) => {
    try { return (await db.get(at(path))).val(); } catch (e) { throw convert(e); }
  };
  cloud.update = async (patch) => {
    try { await db.update(at('/'), patch); } catch (e) { throw convert(e); }
  };
  cloud.user = () => (cloud.account.status === 'in' ? cloud.account : null);
  cloud.now = () => Date.now() + offset;
  cloud.watchIndex = (onValue, onError) => cloud.watch('index', 0, (v) => { cloud.index = v ?? {}; onValue(cloud.index); onPeople(); }, onError);
  cloud.watchConnection = (onValue) => cloud.watch('.info/connected', 0, onValue);

  cloud.signIn = () => auth.signInWithPopup(login, provider);
  cloud.signOut = () => auth.signOut(login);

  /** 名前の登録と変更。名前の予約と同時に書き込むため、同じ名前を2人が取ることはない。 */
  cloud.saveName = async (input) => {
    const name = cleanUserName(input);
    if (!name) throw new Error('名前は1〜20文字で入力してください。「. # $ [ ] /」は使えません');
    const { uid } = authUser;
    const key = userNameKey(name);
    const old = cloud.users[uid]?.key;
    const taken = new Error('この名前は、ほかの人が使っています');
    const owner = await cloud.get(`names/${key}`);
    if (owner && owner !== uid) throw taken;
    try {
      await cloud.update({ [`users/${uid}`]: { name, key }, [`names/${key}`]: uid, ...(old && old !== key && { [`names/${old}`]: null }) });
    } catch (e) {
      if (!e.denied) throw e;
      const now = await cloud.get(`names/${key}`);
      throw now && now !== uid ? taken : new Error('名前を登録できませんでした。共有データベースの設定を確認してください');
    }
  };

  for (const name of ['users', 'creators']) {
    cloud.watch(name, 0, (value) => {
      cloud[name] = value ?? {};
      loaded[name] = true;
      update();
      onPeople();
    });
  }
  cloud.watch('.info/serverTimeOffset', 0, (v) => { offset = v ?? 0; });
  if (login) {
    auth.onAuthStateChanged(login, (user) => {
      stopAdmin();
      stopAdmin = () => {};
      authUser = user;
      admin = false;
      loaded.auth = true;
      loaded.admin = false;
      if (user) stopAdmin = cloud.watch(`admins/${user.uid}`, 0, (v) => { admin = v === true; loaded.admin = true; update(); });
      update();
    });
  }
  update();
  return cloud;
}

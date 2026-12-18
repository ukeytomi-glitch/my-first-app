// 1ラウンドのルール。DOMや音には触れず、時計を注入できるのでテストしやすい。
export const ROUND_MS = 45_000;
export const PASS_MS = 3_000;
export const WARN_MS = 10_000;

/**
 * 重みつきシャッフル。weight が大きいものほど前に来やすい（同じ重みなら普通のシャッフルと同じ）。
 * 45秒で全部は出し切れないとき、後ろのお題ほど出題されないため、重みがそのまま出やすさになる。
 */
export function weightedShuffle(list, rng = Math.random) {
  return list
    .map((item) => ({ item, key: -Math.log(1 - rng()) / (item.weight ?? 1) }))
    .sort((a, b) => a.key - b.key)
    .map(({ item }) => item);
}

export class Round {
  /** onEvent(type, data): question / correct / wrong / pass / warning / clear / timeup */
  constructor(items, { now = () => performance.now(), rng = Math.random, onEvent = () => {} } = {}) {
    if (!items.length) throw new Error('出題できるお題がありません');
    this.queue = weightedShuffle(items, rng);
    this.now = now;
    this.onEvent = onEvent;
    this.index = 0;
    this.correctCount = 0;
    this.wrongCount = 0; // ×を押した回数ではなく、×が付いた問題の数
    this.missed = false; // 今の問題に×が付いたか
    this.passCount = 0;
    this.revealUntil = null;
    this.warned = false;
    this.outcome = null; // 'clear' | 'timeup'
    this.remainingMs = ROUND_MS;
  }

  get current() { return this.queue[this.index]; }
  get revealing() { return this.revealUntil !== null; }

  start() {
    this.endAt = this.now() + ROUND_MS;
    this.onEvent('question', this.current);
  }

  /** 現在時刻まで状態を進める。タイマーは絶対時刻基準なので、描画が遅れてもずれない。 */
  tick() {
    if (this.outcome) return;
    const t = this.now();
    if (this.revealing && this.revealUntil <= t && this.revealUntil < this.endAt) {
      const at = this.revealUntil;
      this.revealUntil = null;
      this.#advance(at);
      if (this.outcome) return;
    }
    this.remainingMs = Math.max(0, this.endAt - t);
    if (this.remainingMs === 0) {
      this.outcome = 'timeup';
      this.onEvent('timeup');
    } else if (!this.warned && this.remainingMs <= WARN_MS) {
      this.warned = true;
      this.onEvent('warning');
    }
  }

  correct() {
    if (!this.#accepting()) return;
    this.correctCount++;
    this.onEvent('correct', this.current);
    this.#advance(this.now());
  }

  wrong() {
    if (!this.#accepting()) return;
    if (!this.missed) this.wrongCount++;
    this.missed = true;
    this.onEvent('wrong');
  }

  pass() {
    if (!this.#accepting()) return;
    this.passCount++;
    this.revealUntil = this.now() + PASS_MS;
    this.onEvent('pass', this.current);
  }

  summary() {
    return {
      correct: this.correctCount, wrong: this.wrongCount, passed: this.passCount,
      asked: Math.min(this.index + 1, this.queue.length), total: this.queue.length,
      cleared: this.outcome === 'clear', remaining: Math.round(this.remainingMs / 100) / 10,
    };
  }

  #accepting() {
    this.tick();
    return !this.outcome && !this.revealing;
  }

  #advance(at) {
    if (this.index + 1 >= this.queue.length) {
      this.remainingMs = Math.max(0, this.endAt - at);
      this.outcome = 'clear';
      this.onEvent('clear');
    } else {
      this.index++;
      this.missed = false;
      this.onEvent('question', this.current);
    }
  }
}

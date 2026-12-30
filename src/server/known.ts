const MIN_AGE = 5_000, PATIENCE = 3_000;

/**
 * The last known answer to a question that TeddyCloud needs 0.1 s for on a quiet day and more than 30 s while a box is loading.
 * Only one such question is under way at a time, and whoever asks waits a moment at most if there is an older answer.
 */
export class Known<T> {
  private last: { value: T; round: number; until: number } | null = null;
  private running: { round: number; answer: Promise<T> } | null = null;
  private round = 0;

  constructor(private load: () => Promise<T>, private minAge = MIN_AGE, private patience = PATIENCE) {}

  /** Something was changed, so the next one asking should see it. */
  touch(): void { this.round++; }

  private ask(): Promise<T> {
    const running = this.running;
    // An answer under way may be from before the change. Then another one follows it, never beside it.
    if (running) return running.round === this.round ? running.answer : running.answer.catch(() => null).then(() => this.ask());
    const round = this.round, start = Date.now();
    const answer = (async () => {
      try {
        const value = await this.load(), took = Date.now() - start;
        // The slower the answer, the longer it has to do.
        this.last = { value, round, until: Date.now() + Math.max(this.minAge, Math.min(took * 5, 60_000)) };
        return value;
      } finally { this.running = null; }
    })();
    this.running = { round, answer };
    return answer;
  }

  /** The answer as it is after the last change, however long that takes. For lists where an older answer would show something that is gone. */
  current(): Promise<T> { return this.last?.round === this.round ? this.get() : this.ask(); }

  /** `otherwise` is the answer if nothing is known in time. Without it the first one asking waits as long as it takes. */
  async get(otherwise?: T): Promise<T> {
    const last = this.last;
    if (last?.round === this.round) {
      if (Date.now() >= last.until) this.ask().catch(() => { /* the older answer stays */ });
      return last.value;
    }
    const fallback = last ? last.value : otherwise, answer = this.ask();
    if (fallback === undefined) return answer;
    let timer: ReturnType<typeof setTimeout>;
    const late = new Promise<T>((done) => { timer = setTimeout(() => done(fallback), this.patience); });
    return Promise.race([answer.catch(() => fallback), late]).finally(() => clearTimeout(timer));
  }
}

/** A small pool of build workers (contract: `BuildRequest`, `BuildReply`). Each worker is given at
 * most `depth` jobs at once, so that the loader keeps the queue and can change its mind cheaply;
 * a cancelled job is told to its worker and its reply, should one still come, is thrown away. */
import type { BuildReply, BuildRequest, Rules, TileBuilt, TileFeatures } from '../contract';

export interface PoolReply {
  job: number;
  built?: TileBuilt;
  ms?: number;
  error?: string;
}

interface Slot {
  worker: Worker;
  jobs: Set<number>;
}

export class Pool {
  private readonly slots: Slot[] = [];
  private readonly where = new Map<number, Slot>();
  private nextJob = 1;
  private ended = false;

  constructor(
    private readonly newWorker: () => Worker,
    readonly size: number,
    private readonly depth: number,
    private readonly onReply: (reply: PoolReply) => void,
  ) {}

  /** Whether a job given now would start soon. */
  get free(): boolean {
    if (this.slots.length < this.size) return true;
    return this.slots.some((s) => s.jobs.size < this.depth);
  }

  get busy(): number {
    return this.where.size;
  }

  /** Gives a job to the least busy worker; the job's number, or 0 when every worker is full. */
  build(features: TileFeatures, rules: Rules): number {
    if (this.ended) return 0;
    let slot = this.slots.reduce<Slot | undefined>(
      (a, s) => (!a || s.jobs.size < a.jobs.size ? s : a),
      undefined,
    );
    if ((!slot || slot.jobs.size > 0) && this.slots.length < this.size) slot = this.spawn();
    if (!slot || slot.jobs.size >= this.depth) return 0;
    const job = this.nextJob++;
    slot.jobs.add(job);
    this.where.set(job, slot);
    const message: BuildRequest = { type: 'build', job, features, rules };
    slot.worker.postMessage(message);
    return job;
  }

  cancel(job: number) {
    const slot = this.where.get(job);
    if (!slot) return;
    slot.jobs.delete(job);
    this.where.delete(job);
    const message: BuildRequest = { type: 'cancel', job };
    slot.worker.postMessage(message);
  }

  dispose() {
    this.ended = true;
    for (const s of this.slots) s.worker.terminate();
    this.slots.length = 0;
    this.where.clear();
  }

  private spawn(): Slot {
    const slot: Slot = { worker: this.newWorker(), jobs: new Set() };
    slot.worker.onmessage = ({ data }: MessageEvent<BuildReply>) => {
      if (this.ended || this.where.get(data.job) !== slot) return; // cancelled, or from before
      slot.jobs.delete(data.job);
      this.where.delete(data.job);
      if (data.type === 'built') this.onReply({ job: data.job, built: data.built, ms: data.ms });
      else this.onReply({ job: data.job, error: data.error });
    };
    slot.worker.onerror = (event: ErrorEvent) => {
      // The worker is lost: its jobs fail, and a new one takes its place when next needed.
      event.preventDefault?.();
      const i = this.slots.indexOf(slot);
      if (i >= 0) this.slots.splice(i, 1);
      slot.worker.terminate();
      for (const job of slot.jobs) {
        this.where.delete(job);
        this.onReply({ job, error: `worker failed: ${event.message ?? 'unknown'}` });
      }
      slot.jobs.clear();
    };
    this.slots.push(slot);
    return slot;
  }
}

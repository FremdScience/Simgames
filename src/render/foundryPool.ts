/** A small pool of foundry workers with a priority queue (visible stuff first). */
import type { SpriteImage } from './foundry/scene';

interface Job {
  id: number;
  key: string;
  res: number;
  priority: number;
  resolve: (imgs: SpriteImage[]) => void;
  reject: (e: Error) => void;
}

export class FoundryPool {
  private workers: Worker[] = [];
  private idle: Worker[] = [];
  private queue: Job[] = [];
  private inflight = new Map<number, Job>();
  private nextId = 1;

  constructor(count = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1))) {
    for (let i = 0; i < count; i++) {
      const w = new Worker(new URL('./foundry/worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (ev: MessageEvent<{ id: number; imgs?: SpriteImage[]; error?: string }>) => {
        const job = this.inflight.get(ev.data.id);
        this.inflight.delete(ev.data.id);
        this.idle.push(w);
        if (job) {
          if (ev.data.imgs) job.resolve(ev.data.imgs);
          else job.reject(new Error(ev.data.error));
        }
        this.pump();
      };
      this.workers.push(w);
      this.idle.push(w);
    }
  }

  get pending(): number {
    return this.queue.length + this.inflight.size;
  }

  request(key: string, res: number, priority = 0): Promise<SpriteImage[]> {
    return new Promise((resolve, reject) => {
      this.queue.push({ id: this.nextId++, key, res, priority, resolve, reject });
      this.pump();
    });
  }

  private pump(): void {
    while (this.idle.length && this.queue.length) {
      // Highest priority first (small queues; linear scan is fine).
      let best = 0;
      for (let i = 1; i < this.queue.length; i++) if (this.queue[i].priority > this.queue[best].priority) best = i;
      const job = this.queue.splice(best, 1)[0];
      const w = this.idle.pop()!;
      this.inflight.set(job.id, job);
      w.postMessage({ id: job.id, key: job.key, res: job.res });
    }
  }

  destroy(): void {
    for (const w of this.workers) w.terminate();
    this.workers = [];
    this.idle = [];
    this.queue = [];
  }
}

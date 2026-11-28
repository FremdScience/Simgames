/** Foundry worker: renders sprites off the main thread. */
import { runJob } from './jobs';

interface Ctx {
  postMessage(msg: unknown, transfer?: Transferable[]): void;
  onmessage: ((ev: MessageEvent<{ id: number; key: string; res: number }>) => void) | null;
}
const ctx = globalThis as unknown as Ctx;

ctx.onmessage = (ev) => {
  const { id, key, res } = ev.data;
  try {
    const imgs = runJob(key, res);
    ctx.postMessage({ id, imgs }, imgs.map((i) => i.pixels.buffer as ArrayBuffer));
  } catch (err) {
    ctx.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};

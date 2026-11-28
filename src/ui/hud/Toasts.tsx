import { toasts } from '../state';

export function Toasts() {
  return (
    <div class="toasts">
      {toasts.value.map((t) => <div key={t.id} class={`panel toast ${t.kind}`}>{t.text}</div>)}
    </div>
  );
}

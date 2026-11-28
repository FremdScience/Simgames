import { loadingText } from '../state';

export function Loading() {
  return (
    <div class="screen loading">
      <div class="spinner" />
      <div>{loadingText.value}</div>
    </div>
  );
}

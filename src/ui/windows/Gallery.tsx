import { useEffect, useRef, useState } from 'preact/hooks';
import { GENERATORS } from '../../render/foundry/buildings';
import { FoundryPool } from '../../render/foundryPool';
import type { SpriteImage } from '../../render/foundry/scene';
import { dialog } from '../state';

/** Browse procedurally generated building art without starting a city. */
export function Gallery() {
  const kinds = Object.keys(GENERATORS);
  const [kind, setKind] = useState(kinds[0] ?? 'res-1');
  const [size, setSize] = useState(GENERATORS[kinds[0]]?.sizes[0] ?? 1);
  const [rot, setRot] = useState(0);
  const [imgs, setImgs] = useState<SpriteImage[]>([]);
  const poolRef = useRef<FoundryPool | null>(null);
  useEffect(() => {
    poolRef.current = new FoundryPool();
    return () => poolRef.current?.destroy();
  }, []);
  useEffect(() => {
    const pool = poolRef.current;
    const g = GENERATORS[kind];
    if (!pool || !g) return;
    let alive = true;
    setImgs([]);
    const count = Math.min(g.variants, size >= 3 ? 6 : 10);
    Promise.all(Array.from({ length: count }, (_, v) => pool.request(`b|${kind}|${size}|${v}|${rot}`, 2).then((r) => r[0])))
      .then((r) => { if (alive) setImgs(r); });
    return () => { alive = false; };
  }, [kind, size, rot]);
  const close = () => (dialog.value = null);
  const g = GENERATORS[kind];
  return (
    <div class="modal-back" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div class="panel window gallery">
        <div class="title"><span>Building Gallery</span><button class="btn small" onClick={close}>✕</button></div>
        <div class="body">
          <div class="preset-row">
            {kinds.map((k) => <button class={`btn small ${k === kind ? 'active' : ''}`} onClick={() => { setKind(k); setSize(GENERATORS[k].sizes[0]); }}>{k}</button>)}
          </div>
          <div class="preset-row">
            {g?.sizes.map((s) => <button class={`btn small ${s === size ? 'active' : ''}`} onClick={() => setSize(s)}>{s}×{s}</button>)}
            <button class="btn small" onClick={() => setRot((rot + 1) & 3)}>Rotate ⟳</button>
            <span class="muted" style={{ alignSelf: 'center' }}>{g ? `${g.variants} variants` : 'No generator yet'}</span>
          </div>
          <div class="gallery-grid">
            {imgs.length === 0 ? <span class="muted">Generating…</span> : imgs.map((im, i) => <SpriteCanvas key={`${kind}-${size}-${rot}-${i}`} img={im} />)}
          </div>
        </div>
      </div>
    </div>
  );
}

function SpriteCanvas(props: { img: SpriteImage }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const { img } = props;
    const ctx = cv.getContext('2d')!;
    const data = ctx.createImageData(img.w, img.h);
    const bg = [95, 138, 62];
    for (let i = 0; i < img.w * img.h; i++) {
      const a = img.pixels[i * 4 + 3] / 255;
      for (let c = 0; c < 3; c++) data.data[i * 4 + c] = img.pixels[i * 4 + c] + bg[c] * (1 - a);
      data.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(data, 0, 0);
  }, [props.img]);
  const scale = props.img.w > 300 ? 0.5 : 1;
  return <canvas ref={ref} width={props.img.w} height={props.img.h} style={{ width: props.img.w * scale, height: props.img.h * scale }} />;
}

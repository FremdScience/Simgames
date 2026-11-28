import { useEffect, useRef, useState } from 'preact/hooks';
import { active } from '../../game/game';
import { latestSlot } from '../../save/slots';
import { money } from '../hud/Hud';
import { launchFromSlot, quitToMenu } from '../host';
import { endScreen, screen } from '../state';

const REASONS: Record<string, { title: string; text: string }> = {
  bankrupt: { title: 'Bankrupt', text: 'The city ran out of money and credit for a whole year. The state has taken over the city’s finances.' },
  ousted: { title: 'Voted Out', text: 'Approval stayed critically low for two years and the citizens recalled their mayor.' },
  deadline: { title: 'Out of Time', text: 'The deadline passed before the goal was reached.' },
};

export function EndScreen() {
  const e = endScreen.value;
  const [canLose, setCanLose] = useState(false);
  if (!e) return null;
  const s = e.summary;
  const won = e.kind === 'won';
  const r = !won && e.reason ? REASONS[e.reason] : null;
  return (
    <div class="modal-back">
      <div class="panel window" style={{ width: 'min(620px, 94vw)' }}>
        <div class="title" style={{ background: won ? 'linear-gradient(180deg,#3d7a4a,#2c5a37)' : 'linear-gradient(180deg,#7a3d3d,#5a2c2c)' }}>
          <span>{won ? `Congratulations, Mayor ${s.mayorName}!` : r?.title ?? 'Game Over'}</span>
        </div>
        <div class="body">
          <p>{won ? `${s.cityName} reached its goal as a healthy, solvent city.` : r?.text}</p>
          <div class="end-stats">
            <div><span class="k">Population</span><b>{s.population.toLocaleString()}</b></div>
            <div><span class="k">Years</span><b>{s.years}</b></div>
            <div><span class="k">Funds</span><b>{money(s.funds)}</b></div>
            <div><span class="k">Approval</span><b>{s.approval}%</b></div>
          </div>
          <PopGraph history={s.history} />
          <div class="row-actions">
            {won ? (
              <>
                <button class="btn primary" onClick={() => { active?.command({ type: 'keepPlaying', canLose }); active?.setSpeed('medium'); endScreen.value = null; }}>Keep Playing</button>
                <label class="row" style={{ margin: 0 }}><input type="checkbox" checked={canLose} onChange={(ev) => setCanLose(ev.currentTarget.checked)} /><span style={{ minWidth: 0 }}>Bankruptcy and recall can still end the game</span></label>
              </>
            ) : <LoadLast />}
            <button class="btn" onClick={() => { endScreen.value = null; quitToMenu(); screen.value = 'newgame'; }}>Start New City</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function LoadLast() {
  const [id, setId] = useState<string | null>(null);
  useEffect(() => { latestSlot().then((s) => setId(s?.id ?? null)).catch(() => setId(null)); }, []);
  return <button class="btn primary" disabled={!id} onClick={() => { endScreen.value = null; if (id) launchFromSlot(id); }}>Load Last Save</button>;
}

function PopGraph(props: { history: { day: number; population: number }[] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const ctx = cv.getContext('2d')!;
    const W = cv.width, H = cv.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#1e2530';
    ctx.fillRect(0, 0, W, H);
    const h = props.history;
    if (h.length < 2) return;
    const max = Math.max(10, ...h.map((p) => p.population));
    ctx.strokeStyle = '#3b4656';
    for (let i = 1; i < 4; i++) { ctx.beginPath(); ctx.moveTo(0, (H * i) / 4); ctx.lineTo(W, (H * i) / 4); ctx.stroke(); }
    ctx.beginPath();
    h.forEach((p, i) => {
      const x = (i / (h.length - 1)) * (W - 8) + 4;
      const y = H - 6 - (p.population / max) * (H - 18);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = '#6fd38a';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#b9c2cf';
    ctx.font = '11px sans-serif';
    ctx.fillText(`Population (peak ${max.toLocaleString()})`, 8, 14);
  }, [props.history]);
  return <canvas ref={ref} width={560} height={140} style={{ width: '100%', borderRadius: 4, marginTop: 8 }} />;
}

/**
 * City Hall (Phase 4): advisors, ordinances, petitions and deals in one tabbed window.
 */
import { BALANCE, type DealType, type OrdinanceCategory } from '../../config/balance';
import { active, setTool } from '../../game/game';
import { ADVISORS, type AdviceAction, type AdvisorInfo, CALM, adviseFor, advisorMood } from '../../shared/advisors';
import type { HudStats } from '../../shared/protocol';
import { money } from '../hud/Hud';
import { cityHallTab, dialog, stats, tool } from '../state';

const SIDES = ['north', 'east', 'south', 'west'];
const DEAL_TEXT: Record<DealType, { verb: string; unit: string; res: 'power' | 'water' | 'road'; income: boolean }> = {
  sellPower: { verb: 'Sell power to', unit: 'MW', res: 'power', income: true },
  buyPower: { verb: 'Buy power from', unit: 'MW', res: 'power', income: false },
  sellWater: { verb: 'Sell water to', unit: 'units', res: 'water', income: true },
  buyWater: { verb: 'Buy water from', unit: 'units', res: 'water', income: false },
  importGarbage: { verb: 'Take garbage from', unit: 'tons', res: 'road', income: true },
  exportGarbage: { verb: 'Send garbage to', unit: 'tons', res: 'road', income: false },
};
const NEED: Record<'power' | 'water' | 'road', string> = { power: 'a power line', water: 'a water pipe', road: 'a road' };

export function CityHallWindow() {
  const s = stats.value;
  const close = () => (dialog.value = null);
  if (!s) return null;
  const tab = cityHallTab.value;
  const openPet = s.policy.petitions.filter((p) => p.status === 'open').length;
  const dealBadge = s.policy.dealOffers.length + (s.policy.businessOffer ? 1 : 0) + s.policy.businessPending.length;
  const tabs: [typeof tab, string, number][] = [['advisors', 'Advisors', 0], ['ordinances', 'Ordinances', 0], ['petitions', 'Petitions', openPet], ['deals', 'Deals', dealBadge]];
  return (
    <div class="modal-back" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div class="panel window cityhall" style={{ width: 'min(920px, 96vw)' }}>
        <div class="title"><span>City Hall — {s.cityName}</span><button class="btn small" onClick={close}>✕</button></div>
        <div class="tabs">
          {tabs.map(([id, label, badge]) => (
            <button class={`btn small ${tab === id ? 'active' : ''}`} onClick={() => (cityHallTab.value = id)}>
              {label}{badge > 0 && <span class="badge">{badge}</span>}
            </button>
          ))}
        </div>
        <div class="body">
          {tab === 'advisors' && <Advisors s={s} />}
          {tab === 'ordinances' && <Ordinances s={s} />}
          {tab === 'petitions' && <Petitions s={s} />}
          {tab === 'deals' && <Deals s={s} />}
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ advisors

/** Procedural portrait (original): head, hair, eyes, mouth by mood. */
export function Portrait(props: { a: AdvisorInfo; mood: 0 | 1 | 2; size?: number }) {
  const { a, mood } = props;
  const size = props.size ?? 64;
  const mouth = mood === 0 ? 'M24 41 Q32 47 40 41' : mood === 1 ? 'M25 43 L39 43' : 'M24 45 Q32 39 40 45';
  const brow = mood === 2 ? ['M20 25 L28 27', 'M44 25 L36 27'] : ['M20 26 L28 25', 'M36 25 L44 26'];
  const hair = [
    <path d="M14 30 Q14 10 32 10 Q50 10 50 30 Q46 18 32 18 Q18 18 14 30Z" fill={a.hair} />,
    <path d="M13 34 Q11 8 32 8 Q53 8 51 34 L48 26 Q44 16 32 16 Q20 16 16 26Z" fill={a.hair} />,
    <path d="M12 46 Q8 8 32 8 Q56 8 52 46 L48 30 Q46 16 32 16 Q18 16 16 30Z" fill={a.hair} />,
    <g fill={a.hair}><circle cx="32" cy="14" r="10" /><circle cx="20" cy="20" r="7" /><circle cx="44" cy="20" r="7" /></g>,
  ][a.hairStyle];
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} class="portrait">
      <rect x="0" y="0" width="64" height="64" rx="10" fill={a.color} opacity="0.35" />
      <path d="M10 64 Q12 50 32 50 Q52 50 54 64Z" fill={a.color} />
      <rect x="27" y="44" width="10" height="8" fill={a.skin} />
      <ellipse cx="32" cy="32" rx="16" ry="18" fill={a.skin} />
      {hair}
      <circle cx="25" cy="31" r="2" fill="#20242c" />
      <circle cx="39" cy="31" r="2" fill="#20242c" />
      {a.glasses && <g fill="none" stroke="#20242c" stroke-width="1.5"><circle cx="25" cy="31" r="5" /><circle cx="39" cy="31" r="5" /><path d="M30 31 L34 31" /></g>}
      <g stroke="#20242c" stroke-width="1.6" fill="none" stroke-linecap="round">
        <path d={brow[0]} /><path d={brow[1]} /><path d={mouth} />
      </g>
    </svg>
  );
}

function runAction(a: AdviceAction): void {
  const g = active;
  if (!g) return;
  switch (a.kind) {
    case 'budget': dialog.value = 'budget'; break;
    case 'tab': cityHallTab.value = a.tab; break;
    case 'dataMap': dialog.value = null; g.showDataMap(a.map); break;
    case 'find': dialog.value = null; g.findProblem(a.what); break;
    case 'build': dialog.value = null; tool.value = { ...tool.value, civic: a.civic }; setTool('civic'); break;
  }
}

function Advisors(props: { s: HudStats }) {
  const s = props.s;
  return (
    <>
      <div class="approval-box">
        <div><b>Mayor approval: {Math.round(s.approval)}%</b> <span class="muted">(what people think, biggest reasons first)</span></div>
        <div class="why-list">
          {s.policy.approvalWhy.length === 0 && <span class="muted">Opinions are still forming.</span>}
          {s.policy.approvalWhy.map((w) => <span class={w.startsWith('+') ? 'posv' : 'negv'}>{w}</span>)}
        </div>
      </div>
      <div class="advisor-grid">
        {ADVISORS.map((a) => {
          const advice = adviseFor(a.id, s);
          const mood = advisorMood(advice);
          return (
            <div class={`advisor mood-${mood}`}>
              <div class="advisor-head">
                <Portrait a={a} mood={mood} size={52} />
                <div><b>{a.name}</b><div class="muted">{a.title}</div></div>
              </div>
              {advice.length === 0 && <div class="advice muted">{CALM[a.id]}</div>}
              {advice.slice(0, 3).map((ad) => (
                <div class={`advice lvl-${ad.level}`}>
                  <span>{ad.text}</span>
                  {ad.action && <button class="btn small" onClick={() => runAction(ad.action!)}>{ad.actionLabel ?? 'Show'}</button>}
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </>
  );
}

// ------------------------------------------------------------------ ordinances

const CAT_NAMES: Record<OrdinanceCategory, string> = {
  finance: 'Finance', safety: 'Safety', health: 'Health', education: 'Education', environment: 'Environment', transport: 'Transportation', promotion: 'Promotion & community',
};

function effectText(e: Partial<Record<string, number>>): string {
  const parts: string[] = [];
  const pct = (v: number) => `${v > 0 ? '+' : '−'}${Math.round(Math.abs(v) * 100)}%`;
  const labels: Record<string, [string, 'pct' | 'pts' | 'demand' | 'hp']> = {
    crime: ['crime', 'pct'], fireRisk: ['fire risk', 'pct'], health: ['health', 'hp'], education: ['education', 'pts'], indPollution: ['factory pollution', 'pct'],
    pollution: ['pollution', 'pct'], garbage: ['garbage', 'pct'], water: ['water use', 'pct'], power: ['power use', 'pct'], traffic: ['traffic', 'pct'],
    landValue: ['land value', 'pts'], demandRes: ['R demand', 'demand'], demandCom: ['C demand', 'demand'], demandInd: ['I demand', 'demand'], approval: ['approval', 'pts'],
  };
  for (const [k, v] of Object.entries(e)) {
    if (!v || !labels[k]) continue;
    const [name, kind] = labels[k];
    parts.push(`${name} ${kind === 'pct' || kind === 'hp' ? pct(v) : kind === 'demand' ? (v > 0 ? '↑' : '↓') : `${v > 0 ? '+' : '−'}${Math.abs(v)}`}`);
  }
  return parts.join(' · ');
}

function Ordinances(props: { s: HudStats }) {
  const s = props.s;
  const pop = s.population;
  const sandbox = s.difficulty === 'sandbox';
  const byCat = new Map<OrdinanceCategory, string[]>();
  for (const [id, o] of Object.entries(BALANCE.ordinances)) {
    if (!byCat.has(o.category)) byCat.set(o.category, []);
    byCat.get(o.category)!.push(id);
  }
  let cost = 0, income = 0;
  for (const id of s.policy.ordinances) {
    const o = BALANCE.ordinances[id];
    cost += (o.costPer1000 ?? 0) * pop / 1000 + (o.costFlat ?? 0);
    income += (o.incomePer1000 ?? 0) * pop / 1000;
  }
  return (
    <>
      <p class="muted" style={{ marginTop: 0 }}>
        Ordinances are city laws. Costs and income scale with population and are paid monthly.
        Active: {s.policy.ordinances.length} · costing {money(cost)}/mo · earning {money(income)}/mo.
      </p>
      <div class="ordinance-grid">
        {Array.from(byCat.entries()).map(([cat, ids]) => (
          <div class="ord-cat">
            <h3>{CAT_NAMES[cat]}</h3>
            {ids.map((id) => {
              const o = BALANCE.ordinances[id];
              const on = s.policy.ordinances.includes(id);
              const locked = !sandbox && pop < o.minPop && !on;
              const c = (o.costPer1000 ?? 0) * pop / 1000 + (o.costFlat ?? 0);
              const inc = (o.incomePer1000 ?? 0) * pop / 1000;
              return (
                <label class={`ordinance ${on ? 'on' : ''} ${locked ? 'locked' : ''}`} title={o.blurb}>
                  <input type="checkbox" checked={on} disabled={locked} onChange={(e) => active?.command({ type: 'ordinance', id, on: e.currentTarget.checked })} />
                  <div>
                    <div><b>{o.name}</b> <span class="muted">{locked ? `🔒 ${o.minPop.toLocaleString()} residents` : inc > 0 ? `earns ${money(inc)}/mo` : c > 0 ? `${money(c)}/mo` : 'free'}</span></div>
                    <div class="muted small">{o.blurb}</div>
                    <div class="effects">{effectText(o.effects as Record<string, number>)}{id === 'nuclear-free' ? ' · no nuclear plants' : ''}</div>
                  </div>
                </label>
              );
            })}
          </div>
        ))}
      </div>
    </>
  );
}

// ------------------------------------------------------------------ petitions

function Petitions(props: { s: HudStats }) {
  const s = props.s;
  const pets = s.policy.petitions;
  const monthsLeft = (day: number) => Math.max(0, Math.ceil((day - s.day) / 30));
  const gw = s.policy.goodwill;
  return (
    <>
      <p class="muted" style={{ marginTop: 0 }}>
        Citizens bring requests. Agreeing (and keeping your word) earns approval; turning people down or breaking a promise costs it.
        Current goodwill: <b class={gw >= 0 ? 'posv' : 'negv'}>{gw >= 0 ? '+' : ''}{gw.toFixed(1)}</b> approval.
      </p>
      {pets.length === 0 && <div class="muted">No petitions right now.</div>}
      {pets.map((p) => (
        <div class={`petition ${p.status}`}>
          <div class="pet-head"><b>{p.group}</b> <span class="muted">· {p.from}</span></div>
          <div class="pet-text">“{p.text}”</div>
          {p.status === 'open' ? (
            <div class="row-actions">
              <span class="muted small">Answer within {monthsLeft(p.deadlineDay)} month(s).</span>
              <button class="btn small primary" onClick={() => active?.command({ type: 'petition', id: p.id, accept: true })}>
                {p.ask.type === 'build' ? 'Promise to build it' : p.ask.type === 'tax' ? `Lower to ${p.ask.max}%` : p.ask.type === 'funding' ? `Fund to ${p.ask.min}%` : p.ask.enact ? 'Pass it' : 'Repeal it'}
              </button>
              <button class="btn small" onClick={() => active?.command({ type: 'petition', id: p.id, accept: false })}>Decline</button>
            </div>
          ) : (
            <div class="muted small">You promised {p.ask.type === 'build' ? p.ask.label : 'this'}: {monthsLeft(p.deadlineDay)} month(s) left to deliver.</div>
          )}
        </div>
      ))}
    </>
  );
}

// ------------------------------------------------------------------ deals

function Deals(props: { s: HudStats }) {
  const s = props.s;
  const pol = s.policy;
  const sandbox = s.difficulty === 'sandbox';
  const placeBusiness = (kind: string) => {
    tool.value = { ...tool.value, business: kind };
    dialog.value = null;
    setTool('business');
  };
  return (
    <>
      {sandbox && <p class="muted">Deals are switched off in Sandbox (money is unlimited).</p>}
      <h3 style={{ marginTop: 0 }}>Neighbors</h3>
      <div class="neighbors">
        {pol.neighbors.map((nb) => {
          const c = s.connections[nb.side];
          return (
            <div class="neighbor">
              <b>{nb.name}</b> <span class="muted">({SIDES[nb.side]} edge)</span>
              <div class="muted small">Relations {nb.mood >= 65 ? 'warm' : nb.mood >= 40 ? 'neutral' : 'frosty'} ({nb.mood})</div>
              <div class="conn small">
                <span class={c.power ? 'posv' : 'muted'}>⚡ {c.power ? 'connected' : 'no line'}</span>
                <span class={c.water ? 'posv' : 'muted'}>💧 {c.water ? 'connected' : 'no pipe'}</span>
                <span class={c.road ? 'posv' : 'muted'}>🛣 {c.road ? 'connected' : 'no road'}</span>
              </div>
            </div>
          );
        })}
      </div>
      <h3>Offers</h3>
      {pol.dealOffers.length === 0 && <div class="muted">No offers right now. Neighbors make new offers every January.</div>}
      {pol.dealOffers.map((o) => {
        const t = DEAL_TEXT[o.type];
        const nb = pol.neighbors[o.neighbor];
        const ok = s.connections[nb.side][t.res];
        return (
          <div class="deal">
            <div><b>{t.verb} {nb.name}</b>: {o.amount.toLocaleString()} {t.unit}/month for {o.months / 12} years</div>
            <div class="muted small">{t.income ? 'They pay' : 'You pay'} {money(o.price)}/month · needs {NEED[t.res]} to the {SIDES[nb.side]} edge {ok ? '(connected)' : '(not yet connected)'}</div>
            <button class="btn small primary" disabled={sandbox} onClick={() => active?.command({ type: 'acceptDeal', offerId: o.id })}>Sign</button>
          </div>
        );
      })}
      <h3>Active deals</h3>
      {pol.deals.length === 0 && <div class="muted">None.</div>}
      {pol.deals.map((d) => {
        const t = DEAL_TEXT[d.type];
        const nb = pol.neighbors[d.neighbor];
        const pen = d.price * BALANCE.deals.penaltyMonths;
        return (
          <div class={`deal ${d.delivered ? '' : 'missed'}`}>
            <div><b>{t.verb} {nb.name}</b>: {d.amount.toLocaleString()} {t.unit}/month · {t.income ? '+' : '−'}{money(d.price)}/month</div>
            <div class="muted small">
              {d.delivered ? 'Delivering' : d.missed ? `Missed ${d.missed} month(s): connect ${NEED[t.res]} to the ${SIDES[nb.side]} edge${t.income ? ' and keep enough spare capacity' : ''}` : `Waiting for ${NEED[t.res]} to the ${SIDES[nb.side]} edge`}
              {' · '}{Math.ceil(d.monthsLeft / 12)} year(s) left
            </div>
            <button class="btn small danger" onClick={() => { if (confirm(`Break this deal? You'll pay a ${money(pen)} penalty.`)) active?.command({ type: 'cancelDeal', dealId: d.id }); }}>Cancel ({money(pen)})</button>
          </div>
        );
      })}
      <h3>Business deals</h3>
      {pol.businessOffer && (() => {
        const b = BALANCE.business[pol.businessOffer.kind];
        return (
          <div class="deal business-offer">
            <div><b>{b.name}</b> · pays {money(b.income)}/month</div>
            <div class="small">{b.pitch}</div>
            <div class="negv small">Downside: {b.downside}</div>
            <div class="muted small">Offer expires in {Math.max(0, Math.ceil((pol.businessOffer.expiresDay - s.day) / 30))} month(s). Once built, tearing it down costs {money(b.income * BALANCE.businessRules.penaltyMonths)}.</div>
            <div class="row-actions">
              <button class="btn small primary" onClick={() => active?.command({ type: 'business', accept: true })}>Accept</button>
              <button class="btn small" onClick={() => active?.command({ type: 'business', accept: false })}>Decline</button>
            </div>
          </div>
        );
      })()}
      {pol.businessPending.map((k) => (
        <div class="deal">
          <div><b>{BALANCE.business[k].name}</b>: signed, waiting for a site ({BALANCE.business[k].size}×{BALANCE.business[k].size})</div>
          <button class="btn small primary" onClick={() => placeBusiness(k)}>Place it</button>
        </div>
      ))}
      {!pol.businessOffer && !pol.businessPending.length && <div class="muted">No business offers. Businesses come knocking as the city grows.</div>}
    </>
  );
}

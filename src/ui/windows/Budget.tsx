import { BALANCE, type Dept } from '../../config/balance';
import { active } from '../../game/game';
import type { ZoneKind } from '../../shared/types';
import { money } from '../hud/Hud';
import { dialog, stats } from '../state';

const ZONE_NAMES: Record<ZoneKind, string> = { res: 'Residential', com: 'Commercial', ind: 'Industrial' };
const DEPTS = Object.keys(BALANCE.services.depts) as Dept[];
const DEPT_HINT: Record<Dept, string> = {
  police: 'Less funding shrinks police coverage and jail space.',
  fire: 'Less funding shrinks fire coverage.',
  health: 'Less funding shrinks clinic and hospital coverage.',
  education: 'Less funding weakens schools, so education falls.',
  parks: 'Underfunded parks add less land value and approval.',
  utilities: 'Underfunded pumps and dumps handle less water and garbage.',
  transit: 'Underfunded transit carries fewer riders.',
};

export function BudgetWindow() {
  const s = stats.value;
  const close = () => (dialog.value = null);
  if (!s) return null;
  const r = s.report;
  const income = r.resTax + r.comTax + r.indTax + r.ordinanceIncome + r.dealIncome + r.businessIncome;
  const expenses = r.roads + r.power + r.loans + DEPTS.reduce((a, d) => a + r[d], 0) + r.ordinances + r.deals;
  const net = income - expenses;
  const send = (cmd: Parameters<NonNullable<typeof active>['command']>[0]) => active?.command(cmd);
  const sandbox = s.difficulty === 'sandbox';
  const biggest = [
    ['Residential taxes', r.resTax], ['Commercial taxes', r.comTax], ['Industrial taxes', r.indTax],
  ].sort((a, b) => (b[1] as number) - (a[1] as number))[0];
  const costliest = [['Road upkeep', r.roads], ['Power plants', r.power], ['Loan payments', r.loans], ...DEPTS.map((d) => [BALANCE.services.depts[d], r[d]])]
    .sort((a, b) => (b[1] as number) - (a[1] as number))[0];
  const row = (label: string, v: number, neg = false) => (
    <tr><td>{label}</td><td class={`num ${neg && v > 0 ? 'negv' : ''}`}>{neg && v > 0 ? '-' : ''}{money(v)}</td><td class="num muted">{neg && v > 0 ? '-' : ''}{money(v * 12)}</td></tr>
  );
  return (
    <div class="modal-back" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div class="panel window" style={{ width: 'min(820px, 96vw)' }}>
        <div class="title"><span>Budget — {s.cityName}</span><button class="btn small" onClick={close}>✕</button></div>
        <div class="body budget">
          <div class="budget-grid">
            <div>
              <h3>Last month</h3>
              <table class="money-table">
                <thead><tr><th /><th class="num">Month</th><th class="num">Per year</th></tr></thead>
                <tbody>
                  {row('Residential taxes', r.resTax)}
                  {row('Commercial taxes', r.comTax)}
                  {row('Industrial taxes', r.indTax)}
                  {r.ordinanceIncome > 0 && row('Ordinance income', r.ordinanceIncome)}
                  {r.dealIncome > 0 && row('Neighbor deals', r.dealIncome)}
                  {r.businessIncome > 0 && row('Business deals', r.businessIncome)}
                  <tr class="sum"><td>Income</td><td class="num">{money(income)}</td><td class="num muted">{money(income * 12)}</td></tr>
                  {row('Road upkeep', r.roads, true)}
                  {row('Power plants', r.power, true)}
                  {DEPTS.filter((d) => r[d] > 0).map((d) => row(BALANCE.services.depts[d], r[d], true))}
                  {r.ordinances > 0 && row('Ordinances', r.ordinances, true)}
                  {r.deals > 0 && row('Neighbor deals', r.deals, true)}
                  {row('Loan payments', r.loans, true)}
                  <tr class="sum"><td>Running costs</td><td class="num negv">-{money(expenses)}</td><td class="num muted">-{money(expenses * 12)}</td></tr>
                  <tr class="sum big"><td>Net</td><td class={`num ${net < 0 ? 'negv' : 'posv'}`}>{net >= 0 ? '+' : ''}{money(net)}</td><td class="num muted">{net >= 0 ? '+' : ''}{money(net * 12)}</td></tr>
                </tbody>
              </table>
              <p class="muted" style={{ fontSize: 12 }}>
                Biggest income: <b>{biggest[0]}</b>. Biggest cost: <b>{costliest[0]}</b>.
                {r.construction > 0 && <> One-off spending this month (construction, penalties; not included above): {money(r.construction)}.</>}
                {net < 0 && <><br />You are losing money each month: raise taxes a little, or cut funding.</>}
              </p>
            </div>
            <div>
              <h3>Taxes</h3>
              {(['res', 'com', 'ind'] as ZoneKind[]).map((z) => (
                <label class="row">
                  <span>{ZONE_NAMES[z]}</span>
                  <input type="range" min={BALANCE.taxes.min} max={BALANCE.taxes.max} step={1} value={s.budget.tax[z]}
                    onInput={(e) => send({ type: 'setTax', zone: z, rate: +e.currentTarget.value })} />
                  <span class={`taxv ${s.budget.tax[z] > 9 ? 'negv' : s.budget.tax[z] < 6 ? 'posv' : ''}`}>{s.budget.tax[z]}%</span>
                </label>
              ))}
              <p class="muted" style={{ fontSize: 11, marginTop: 0 }}>Above {BALANCE.demand.neutralTax}% slows growth and hurts approval; below boosts both but earns less.</p>
              <h3>Funding</h3>
              {(['roads', 'power', ...DEPTS] as const).map((d) => (
                <label class="row" title={d === 'roads' ? 'Underfunded roads annoy citizens.' : d === 'power' ? 'Underfunded plants produce less power.' : DEPT_HINT[d as Dept]}>
                  <span>{d === 'roads' ? 'Roads' : d === 'power' ? 'Power plants' : BALANCE.services.depts[d as Dept]}</span>
                  <input type="range" min={0} max={120} step={5} value={s.budget.funding[d]}
                    onInput={(e) => send({ type: 'setFunding', dept: d, pct: +e.currentTarget.value })} />
                  <span class="taxv">{s.budget.funding[d]}%</span>
                </label>
              ))}
              <p class="muted" style={{ fontSize: 11, marginTop: 0 }}>Hover a department to see what cutting it does. Above 100% gives a small boost.</p>
            </div>
          </div>
          {!sandbox && (
            <>
              <h3>Loans</h3>
              <div class="loans">
                {s.loans.length === 0 && <span class="muted">No loans.</span>}
                {s.loans.map((l) => (
                  <div class="loan">
                    <span>{l.emergency ? 'Emergency loan' : 'Loan'} · {(l.rate * 100).toFixed(1)}%</span>
                    <span class="muted">{money(l.remaining)} left · {money(l.payment)}/mo · {Math.ceil(l.monthsLeft / 12)} yrs</span>
                    <button class="btn small" disabled={s.funds < l.remaining} onClick={() => send({ type: 'repay', loanId: l.id })}>Repay {money(l.remaining)}</button>
                  </div>
                ))}
              </div>
              <div class="row-actions">
                <button class="btn" disabled={s.loans.length >= s.maxLoans || s.loans.some((l) => l.emergency)} onClick={() => send({ type: 'borrow' })}>
                  Borrow {money(s.loanAmount)} at {(s.loanRate * 100).toFixed(1)}% ({s.loans.filter((l) => !l.emergency).length}/{s.maxLoans})
                </button>
                {s.canEmergencyLoan && (
                  <button class="btn danger" onClick={() => send({ type: 'borrow', emergency: true })}>
                    Emergency loan {money(BALANCE.loans.emergencyAmount)} at {(s.loanRate * BALANCE.loans.emergencyRateMultiplier * 100).toFixed(1)}%
                  </button>
                )}
              </div>
              {s.bankruptMonths > 0 && <p class="negv" style={{ fontSize: 12 }}>Bankrupt for {s.bankruptMonths} month(s): after {BALANCE.lose.bankruptMonths} the state takes over.</p>}
            </>
          )}
          <div class="row-actions"><button class="btn primary" onClick={close}>Done</button></div>
        </div>
      </div>
    </div>
  );
}

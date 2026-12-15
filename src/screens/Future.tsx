import { useMemo, useState } from 'react';
import { addMonths, fmtMonth, monthDiff, monthRange, thisMonth, today } from '../domain/dates';
import { goalStatus, monthSummary, netWorth, netWorthHistory, sumKind, txOfMonth, type Data } from '../domain/ledger';
import { commas, parseAmount, pct, yen, yenCompact } from '../domain/money';
import {
  educationTotals,
  houseAffordability,
  leaveImpacts,
  loanPayment,
  monthlySavingCapacity,
  retirementCheck,
  returnSensitivity,
  SCENARIOS,
  simulateAll,
  valueAtYears,
  type StartState,
} from '../domain/simulation';
import type { Goal, LifeEvent, LifeEventType, Member, PlanAssumptions } from '../domain/types';
import { memberName, partnerOf, remove, save, uid, undo, updateHousehold, updatePlan, useData, useLocal, type AppData } from '../store/app';
import { Lines } from '../ui/charts';
import { Icon } from '../ui/icons';
import { Meter, Seg, SheetHead, sheet, Switch, undoToast, useSheet } from '../ui/kit';
import { go, useNav, type FutureSeg } from '../ui/nav';

const SC_COLOR = { optimistic: 'var(--s1-c)', standard: 'var(--s2-c)', cautious: 'var(--s3-c)' } as const;

export function Future() {
  const { future } = useNav();
  return (
    <div className="screen">
      <header className="topbar">
        <h1>将来</h1>
        {future === 'forecast' && (
          <button className="link" style={{ paddingRight: 8 }} onClick={() => sheet.open(<PlanSheet />, { label: '前提条件', tall: true })}>
            前提を編集
          </button>
        )}
        {future === 'events' && (
          <button className="link" style={{ paddingRight: 8 }} onClick={() => sheet.open(<EventSheet type="custom" />, { label: 'イベントを追加', tall: true })}>
            <Icon name="plus" size={18} />
            追加
          </button>
        )}
        {future === 'goals' && (
          <button className="link" style={{ paddingRight: 8 }} onClick={() => sheet.open(<GoalSheet />, { label: '目標を追加', tall: true })}>
            <Icon name="plus" size={18} />
            目標を追加
          </button>
        )}
      </header>
      <div className="tabpage">
        <div className="seg-wrap">
          <Seg<FutureSeg>
            label="表示の切り替え"
            value={future}
            onChange={(v) => go({ future: v })}
            options={[
              { value: 'forecast', label: '資産予測' },
              { value: 'events', label: 'ライフイベント' },
              { value: 'goals', label: '貯蓄目標' },
            ]}
          />
        </div>
        {future === 'forecast' && <Forecast />}
        {future === 'events' && <Events />}
        {future === 'goals' && <Goals />}
      </div>
    </div>
  );
}

export function startState(d: Data): StartState {
  const nw = netWorth(d, today());
  // カードの未払いはすぐ払う額なので預金から引き、ローンだけを負債として扱う
  return { month: thisMonth(), cash: nw.cash + nw.other - nw.cardUnpaid, invest: nw.invest, debt: nw.loans };
}

/** 実績(直近3か月)から前提を作る */
export function planFromActuals(d: AppData): Partial<PlanAssumptions> {
  const months = [1, 2, 3].map((i) => addMonths(thisMonth(), -i));
  const income: Record<string, number> = {};
  for (const m of d.household.members) income[m.id] = 0;
  let living = 0;
  let rent = 0;
  for (const ym of months) {
    for (const t of txOfMonth(d.tx, ym)) {
      if (t.kind === 'income' && t.category !== 'bonus') {
        if (t.scope === 'personal') income[t.owner] = (income[t.owner] || 0) + t.amount / 3;
        else for (const m of d.household.members) income[m.id] += (t.amount * ((d.household.defaultSplit[m.id] ?? 50) / 100)) / 3;
      }
      if (t.kind === 'expense') {
        living += t.amount / 3;
        if (t.category === 'housing') rent += t.amount / 3;
      }
    }
  }
  const yearAgo = monthRange(addMonths(thisMonth(), -12), addMonths(thisMonth(), -1));
  const bonus = yearAgo.reduce((s, ym) => s + sumKind(txOfMonth(d.tx, ym).filter((t) => t.category === 'bonus'), 'income'), 0);
  const round = (v: number) => Math.round(v / 1000) * 1000;
  return {
    monthlyIncome: Object.fromEntries(Object.entries(income).map(([k, v]) => [k, round(v)])),
    annualBonus: round(bonus),
    monthlyLiving: round(living),
    rent: round(rent),
  };
}

function Forecast() {
  const d = useData();
  const plan = d.plan;
  const members = d.household.members;
  const ready = members.some((m) => (plan.monthlyIncome[m.id] || 0) > 0) && plan.monthlyLiving > 0;
  const start = useMemo(() => startState(d), [d]);
  const res = useMemo(() => simulateAll(start, plan, d.event, members), [start, plan, d.event, members]);
  const hist = useMemo(() => netWorthHistory(d, 12), [d]);
  const capacity = monthlySavingCapacity(plan, members);
  const actualAvg = [1, 2, 3].map((i) => monthSummary(d, addMonths(thisMonth(), -i)).net).reduce((a, b) => a + b, 0) / 3;
  const house = houseAffordability(plan, members, start.cash);
  const edu = d.event.filter((e) => e.type === 'education' && e.education && e.enabled);
  const leaves = leaveImpacts(plan, d.event, members);
  const retire = retirementCheck(plan, members, res.standard);
  const sens = useMemo(() => returnSensitivity(start, plan, d.event, members), [start, plan, d.event, members]);
  const [showSens, setShowSens] = useState(false);
  const shortfall = SCENARIOS.map((s) => ({ ...s, at: res[s.key].shortfall })).filter((s) => s.at);

  if (!ready)
    return (
      <div className="scroll">
        <div className="onboard">
          <p className="t">将来の資産をシミュレーション</p>
          <p className="label">手取り収入と毎月の生活費を入れると、5年後・10年後・20年後の資産を楽観・標準・慎重の3通りで予測します。結婚、住宅購入、出産、育休などのイベントも反映できます。</p>
          <button
            className="btn primary"
            onClick={() => {
              updatePlan({ ...planFromActuals(d), auto: true });
              sheet.open(<PlanSheet />, { label: '前提条件', tall: true });
            }}
          >
            {d.tx.length ? '家計簿の実績から入力して始める' : '前提を入力して始める'}
          </button>
        </div>
      </div>
    );

  const n = plan.horizonYears * 12;
  const labels = [...hist.slice(0, -1).map((p) => p.month), ...monthRange(thisMonth(), addMonths(thisMonth(), n))];
  const off = hist.length - 1;
  const actual = [...hist.map((p) => p.cash + p.other + p.invest - p.cardUnpaid), ...new Array(n).fill(null)];
  const scen = SCENARIOS.map((s) => ({
    name: s.label,
    color: SC_COLOR[s.key],
    values: [...new Array(off).fill(null), ...res[s.key].points.map((p) => p.fin)],
    forecastFrom: off,
    endLabel: true,
  }));
  const years = [5, 10, 20].filter((y) => y <= plan.horizonYears);
  const yearTicks = [off, ...[10, 20, 30].filter((y) => y < plan.horizonYears).map((y) => off + y * 12), labels.length - 1];

  return (
    <div className="scroll" style={{ paddingBottom: 24 }}>
      <div style={{ height: 196, padding: '0 16px' }}>
        <Lines
          labels={labels.map((m, i) => (i === off ? '現在' : m.slice(0, 4) + '年'))}
          xTicks={yearTicks}
          series={[{ name: '実績', color: 'var(--text)', values: actual }, ...scen]}
          readout={(i) =>
            i < 0 ? (
              <span className="legend">
                <span>
                  <i className="ln" style={{ background: 'var(--text)' }} />
                  実績(確定)
                </span>
                <span>
                  <i className="dash" style={{ color: 'var(--text-2)' }} />
                  予測
                </span>
                <span className="muted">預金と投資の合計</span>
              </span>
            ) : (
              <>
                <span className="muted">{fmtMonth(labels[i])}</span>
                {i <= off ? (
                  <span className="num">実績 {yen(actual[i] ?? 0)}</span>
                ) : (
                  SCENARIOS.map((s) => (
                    <span key={s.key} className="num">
                      <span className="muted">{s.label}</span> {yenCompact(res[s.key].points[i - off]?.fin ?? 0)}
                    </span>
                  ))
                )}
              </>
            )
          }
        />
      </div>

      <div className="grid-table" style={{ marginTop: 12 }}>
        <span className="h" />
        {SCENARIOS.map((s) => (
          <span key={s.key} className="h">
            <span className="legend">
              <span>
                <i style={{ background: SC_COLOR[s.key] }} />
                {s.label}
              </span>
            </span>
          </span>
        ))}
        <span className="rh">現在</span>
        <span className="em" style={{ gridColumn: 'span 3' }}>
          {yen(start.cash + start.invest)}
        </span>
        {years.map((y) => (
          <Row key={y} label={`${y}年後`} values={SCENARIOS.map((s) => valueAtYears(res[s.key], y) ?? 0)} />
        ))}
      </div>
      <p className="form-note">
        預金と投資の合計で、ローンは引いていません。
        {res.standard.points.some((p) => p.debt > 0) && `ローン残高は ${years.map((y) => `${y}年後 ${yenCompact(res.standard.points[y * 12]?.debt ?? 0)}`).join('、')}。`}
        利回り {SCENARIOS.map((s) => `${s.label}${plan.scenarios[s.key].returnRate}%`).join(' / ')}。前提はすべて編集できます。
      </p>

      {shortfall.length > 0 && (
        <div className="notice warn" style={{ marginTop: 12 }}>
          <Icon name="alert" size={20} />
          <span className="msg" style={{ whiteSpace: 'normal' }}>
            {shortfall.map((s) => `${s.label}: ${fmtMonth(s.at!)}に資金が不足`).join(' / ')}
          </span>
        </div>
      )}

      <div className="section-h">今の家計でできること</div>
      <div className="metric">
        <span className="t">毎月の貯蓄可能額</span>
        <span className="v num">{yen(capacity)}</span>
        <span className="s">手取り(賞与を月割り) − 生活費。実績は直近3か月平均 {yen(Math.round(actualAvg), { sign: true })}</span>
      </div>
      <div className="metric">
        <span className="t">住宅購入可能額</span>
        <span className="v num">{yen(house.price)}</span>
        <span className="s">
          借入 {yenCompact(house.loan)} + 頭金 {yenCompact(house.down)}。返済 月{yen(house.payment)}(手取りの25%・金利{house.rate}%・{house.years}年)、諸費用7%を除く
        </span>
      </div>
      <div className="metric">
        <span className="t">教育費の準備額</span>
        <span className="v num">{edu.length ? yen(edu.reduce((s, e) => s + educationTotals(e.education!.birth, e.education!.plan).univ, 0)) : '—'}</span>
        <span className="s">
          {edu.length
            ? edu
                .map((e) => {
                  const t = educationTotals(e.education!.birth, e.education!.plan);
                  const months = Math.max(1, monthDiff(thisMonth(), t.entryMonth));
                  return `${e.name}: ${fmtMonth(t.entryMonth)}の大学入学までに${yenCompact(t.univ)}(毎月${yen(Math.ceil(t.univ / months))})、高校までの総額${yenCompact(t.total - t.univ)}`;
                })
                .join(' / ')
            : 'イベントに「子どもの教育費」を追加すると計算します'}
        </span>
      </div>
      <div className="metric">
        <span className="t">育休・時短中の収支</span>
        <span className="v num">{leaves.length ? yen(leaves[0].during, { sign: true }) : '—'}</span>
        <span className="s">
          {leaves.length ? leaves.map((l) => `${l.name}: 通常 ${yen(l.normal, { sign: true })} → ${yen(l.during, { sign: true })}/月`).join(' / ') : 'イベントに「育児休業」「時短勤務」を追加すると計算します'}
        </span>
      </div>
      <div className="metric">
        <span className="t">老後資金</span>
        <span className="v num">{retire.assets !== undefined ? yen(retire.assets) : '—'}</span>
        <span className="s">
          {retire.month
            ? `${fmtMonth(retire.month)}(${plan.retireAge}歳)時点の資産・標準。95歳までの不足額の目安 ${yenCompact(retire.needed)}(今の価値)`
            : `生年を入れると退職時点の資産を計算します。不足額の目安 ${yenCompact(retire.needed)}`}
        </span>
      </div>
      <button className="metric" onClick={() => setShowSens(!showSens)} aria-expanded={showSens}>
        <span className="t">投資利回り別の資産</span>
        <span className="v">
          <Icon name={showSens ? 'down' : 'right'} size={18} />
        </span>
        <span className="s">他の前提は標準のまま、利回りだけを変えた予測</span>
      </button>
      {showSens && (
        <div className="grid-table" style={{ gridTemplateColumns: '72px repeat(2, minmax(0,1fr))' }}>
          <span className="h">年利</span>
          <span className="h">10年後</span>
          <span className="h">20年後</span>
          {sens.map((r) => (
            <Row key={r.rate} label={`${r.rate}%`} values={r.values} />
          ))}
        </div>
      )}
      <p className="form-note">
        予測は概算です。税制・社会保険・金利・相場の変化を正確には反映しません。住宅など不動産の価値は資産に含めません。
      </p>
    </div>
  );
}

function Row({ label, values }: { label: string; values: number[] }) {
  return (
    <>
      <span className="rh">{label}</span>
      {values.map((v, i) => (
        <span key={i} className={v < 0 ? 'danger-text' : ''}>
          {yenCompact(Math.round(v))}
        </span>
      ))}
    </>
  );
}

/* ───────── 前提条件 ───────── */

export function PlanSheet() {
  const d = useData();
  const { close } = useSheet();
  const [p, setP] = useState<PlanAssumptions>(d.plan);
  const [members, setMembers] = useState<Member[]>(d.household.members);
  const set = (patch: Partial<PlanAssumptions>) => setP({ ...p, ...patch, auto: false });
  const numField = (label: string, value: number, onChange: (v: number) => void, suffix = '円', hint?: string) => (
    <label className="field">
      <span className="fl">{label}</span>
      <input inputMode="numeric" value={value ? (suffix === '円' ? commas(value) : String(value)) : ''} placeholder={hint || '0'} onChange={(e) => onChange(parseAmount(e.target.value))} />
      <span className="suffix">{suffix}</span>
    </label>
  );
  const commit = () => {
    const ch = [updatePlan(p), updateHousehold({ members })];
    close();
    undoToast('前提条件を保存しました', () => undo(ch));
  };
  return (
    <>
      <SheetHead
        title="前提条件"
        right={
          <button className="link" onClick={() => setP({ ...p, ...planFromActuals(d), auto: false })}>
            実績から入力
          </button>
        }
      />
      <div className="sheet-body">
        <div className="section-h">収入(手取り)</div>
        {members.map((m, i) => (
          <div key={m.id}>
            {numField(`${m.name}の月収`, p.monthlyIncome[m.id] || 0, (v) => set({ monthlyIncome: { ...p.monthlyIncome, [m.id]: v } }))}
            <label className="field">
              <span className="fl">{m.name}の生年</span>
              <input
                inputMode="numeric"
                value={m.birthYear || ''}
                placeholder="例 1994"
                onChange={(e) => {
                  const y = Number(e.target.value.replace(/[^\d]/g, '').slice(0, 4)) || undefined;
                  setMembers(members.map((x, j) => (j === i ? { ...x, birthYear: y } : x)));
                }}
              />
              <span className="suffix">年</span>
            </label>
          </div>
        ))}
        {numField('賞与(年間・世帯)', p.annualBonus, (v) => set({ annualBonus: v }))}
        <div className="section-h">支出</div>
        {numField('毎月の生活費', p.monthlyLiving, (v) => set({ monthlyLiving: v }), '円', '住居費を含む')}
        {numField('うち家賃', p.rent, (v) => set({ rent: v }))}
        {numField('生活防衛資金', p.emergencyFund, (v) => set({ emergencyFund: v }))}
        {numField('余剰の投資割合', p.investRatio, (v) => set({ investRatio: Math.min(100, v) }), '%')}
        <div className="section-h">老後</div>
        {numField('退職年齢', p.retireAge, (v) => set({ retireAge: v || 65 }), '歳')}
        {numField('年金(世帯・月)', p.pensionMonthly, (v) => set({ pensionMonthly: v }))}
        {numField('老後の生活費(月)', p.retireLiving, (v) => set({ retireLiving: v }))}
        {numField('予測する年数', p.horizonYears, (v) => set({ horizonYears: Math.max(5, Math.min(50, v || 30)) }), '年')}
        <div className="section-h">3つのシナリオ(年率)</div>
        <div className="grid-table" style={{ gridTemplateColumns: '96px repeat(3, minmax(0,1fr))' }}>
          <span className="h" />
          {SCENARIOS.map((s) => (
            <span key={s.key} className="h">
              {s.label}
            </span>
          ))}
          {(
            [
              ['returnRate', '投資利回り'],
              ['incomeGrowth', '収入の上昇'],
              ['inflation', '物価上昇'],
            ] as const
          ).map(([k, l]) => (
            <div key={k} style={{ display: 'contents' }}>
              <span className="rh">{l}</span>
              {SCENARIOS.map((s) => (
                <span key={s.key}>
                  <input
                    className="inline-amount"
                    style={{ width: 64, background: 'var(--bg)' }}
                    inputMode="decimal"
                    value={String(p.scenarios[s.key][k])}
                    onChange={(e) => {
                      const v = Number(e.target.value.replace(/[^\d.-]/g, ''));
                      set({ scenarios: { ...p.scenarios, [s.key]: { ...p.scenarios[s.key], [k]: isFinite(v) ? v : 0 } } });
                    }}
                    aria-label={`${s.label}の${l}(%)`}
                  />
                </span>
              ))}
            </div>
          ))}
        </div>
        <p className="form-note">金額は今の価値で入力します。物価上昇率でふくらませて計算し、収入は上昇率で毎年増やします。</p>
      </div>
      <div className="sheet-foot">
        <button className="btn primary" onClick={commit}>
          保存
        </button>
      </div>
    </>
  );
}

/* ───────── ライフイベント ───────── */

const TEMPLATES: { type: LifeEventType; label: string }[] = [
  { type: 'wedding', label: '結婚式' },
  { type: 'honeymoon', label: '新婚旅行' },
  { type: 'house', label: 'マイホーム購入' },
  { type: 'car', label: '車の購入' },
  { type: 'birth', label: '出産' },
  { type: 'parental_leave', label: '育児休業' },
  { type: 'short_time', label: '時短勤務' },
  { type: 'education', label: '子どもの教育費' },
  { type: 'insurance', label: '保険' },
  { type: 'retirement', label: '退職金' },
  { type: 'custom', label: 'その他' },
];

function eventDefaults(type: LifeEventType, me: string): Omit<LifeEvent, 'createdAt' | 'updatedAt'> {
  const start = addMonths(thisMonth(), 12);
  const base = { id: uid(), type, start, oneTime: 0, monthlyCost: 0, monthlyIncome: 0, months: 0, enabled: true };
  switch (type) {
    case 'wedding':
      return { ...base, name: '結婚式', oneTime: 3_000_000 };
    case 'honeymoon':
      return { ...base, name: '新婚旅行', oneTime: 600_000 };
    case 'house':
      return { ...base, name: 'マイホーム購入', start: addMonths(thisMonth(), 36), house: { price: 45_000_000, down: 4_500_000, rate: 1.0, years: 35, rentNow: 0 }, monthlyCost: 20_000 };
    case 'car':
      return { ...base, name: '車の購入', oneTime: 3_000_000 };
    case 'birth':
      return { ...base, name: '第1子の出産', oneTime: 100_000, monthlyCost: 30_000, monthlyIncome: 12_500, months: 216 };
    case 'parental_leave':
      return { ...base, name: '育児休業', member: me, months: 12, ratio: 75 };
    case 'short_time':
      return { ...base, name: '時短勤務', member: me, months: 36, ratio: 75, start: addMonths(thisMonth(), 24) };
    case 'education':
      return { ...base, name: '第1子の教育費', education: { birth: addMonths(thisMonth(), 12), plan: 'public' } };
    case 'insurance':
      return { ...base, name: '生命保険', start: thisMonth(), monthlyCost: 8_000 };
    case 'retirement':
      return { ...base, name: '退職金', oneTime: -15_000_000, start: addMonths(thisMonth(), 360) };
    default:
      return { ...base, name: '' };
  }
}

const EVENT_HINT: Partial<Record<LifeEventType, string>> = {
  birth: '一時的な支出は出産費用から出産育児一時金を引いた額の目安。毎月の増減は子の生活費と児童手当(18年間)です。',
  parental_leave: '休業中の手取りに対する割合。育児休業給付は最初の6か月が手取りの約8割、その後約6割が目安です(賞与は割合に応じて減らします)。',
  short_time: '時短中の手取りに対する割合。',
  education: '文部科学省「子供の学習費調査」(令和3年度)などを丸めた年額の目安で、幼稚園(3歳)から大学4年までを計算します。',
  house: '購入月に頭金と諸費用(価格の7%)を支払い、以後はローン返済。家賃は購入月からなくなります。毎月の増減には固定資産税・修繕費などを入れます。',
  retirement: '受け取る額をマイナスの支出として入れます。',
};

function Events() {
  const d = useData();
  const { me } = useLocal();
  return (
    <div className="scroll" style={{ paddingBottom: 24 }}>
      <div className="template-chips" role="group" aria-label="テンプレートから追加">
        {TEMPLATES.map((t) => (
          <button key={t.type} className="chip ghost" onClick={() => sheet.open(<EventSheet type={t.type} />, { label: `${t.label}を追加`, tall: true })}>
            <Icon name="plus" size={16} />
            {t.label}
          </button>
        ))}
      </div>
      {d.event.length === 0 && <p className="form-note">予定しているイベントを追加すると、将来の資産予測に反映されます。</p>}
      {d.event.map((e) => (
        <div key={e.id} className="row two">
          <button type="button" className="main" style={{ textAlign: 'left', minHeight: 56 }} onClick={() => sheet.open(<EventSheet event={e} type={e.type} />, { label: e.name, tall: true })}>
            <div className="t">{e.name}</div>
            <div className="s">
              {fmtMonth(e.start)} · {eventSummary(e, d.household.members, me)}
            </div>
          </button>
          <Switch on={e.enabled} label={`${e.name}を予測に含める`} onChange={(on) => save('event', { ...e, enabled: on })} />
        </div>
      ))}
    </div>
  );
}

function eventSummary(e: LifeEvent, members: Member[], me: string): string {
  const who = e.member ? (e.member === me ? '自分' : members.find((m) => m.id === e.member)?.name || '') : '';
  const dur = e.months ? `${e.months >= 12 && e.months % 12 === 0 ? e.months / 12 + '年' : e.months + 'か月'}` : '';
  switch (e.type) {
    case 'house':
      return `${yenCompact(e.house!.price)} · 返済 月${yen(Math.round(loanPayment(e.house!.price - e.house!.down, e.house!.rate, e.house!.years)))}`;
    case 'education':
      return `${e.education!.plan === 'public' ? 'すべて公立' : e.education!.plan === 'private' ? 'すべて私立' : '高校まで公立・大学私立'} · 総額${yenCompact(educationTotals(e.education!.birth, e.education!.plan).total)}`;
    case 'parental_leave':
    case 'short_time':
      return `${who} · ${dur} · 手取りの${e.ratio ?? 100}%`;
    default: {
      const parts = [];
      if (e.oneTime) parts.push(e.oneTime < 0 ? `受取 ${yenCompact(-e.oneTime)}` : `一時 ${yenCompact(e.oneTime)}`);
      if (e.monthlyCost) parts.push(`月 +${yenCompact(e.monthlyCost)}`);
      if (e.monthlyIncome) parts.push(`収入 月${e.monthlyIncome > 0 ? '+' : ''}${yenCompact(e.monthlyIncome)}`);
      if (dur) parts.push(dur);
      return parts.join(' · ') || '金額未設定';
    }
  }
}

export function EventSheet({ event, type }: { event?: LifeEvent; type: LifeEventType }) {
  const d = useData();
  const { me } = useLocal();
  const { close } = useSheet();
  const partner = partnerOf(d.household, me);
  const [e, setE] = useState<Omit<LifeEvent, 'createdAt' | 'updatedAt'>>(event || eventDefaults(type, me));
  const set = (p: Partial<LifeEvent>) => setE({ ...e, ...p });
  const money = (label: string, v: number, on: (n: number) => void, allowNeg = false) => (
    <label className="field">
      <span className="fl">{label}</span>
      <input inputMode={allowNeg ? 'text' : 'numeric'} value={v ? commas(v) : ''} placeholder="0" onChange={(x) => on(allowNeg ? Math.round(Number(x.target.value.replace(/[^\d-]/g, '')) || 0) : parseAmount(x.target.value))} />
      <span className="suffix">円</span>
    </label>
  );
  const commit = () => {
    const ch = save('event', { ...e, name: e.name.trim() || TEMPLATES.find((t) => t.type === e.type)?.label || 'イベント' });
    close();
    undoToast(event ? 'イベントを更新しました' : 'イベントを追加しました', () => undo([ch]));
  };
  return (
    <>
      <SheetHead title={event ? event.name : `${TEMPLATES.find((t) => t.type === type)?.label}を追加`} />
      <div className="sheet-body">
        <label className="field">
          <span className="fl">名前</span>
          <input value={e.name} onChange={(x) => set({ name: x.target.value })} maxLength={30} />
        </label>
        <label className="field">
          <span className="fl">{e.type === 'education' ? '計算の開始' : '時期'}</span>
          <input type="month" value={e.start} onChange={(x) => x.target.value && set({ start: x.target.value })} />
        </label>
        {e.type === 'house' && e.house && (
          <>
            {money('物件価格', e.house.price, (v) => set({ house: { ...e.house!, price: v } }))}
            {money('頭金', e.house.down, (v) => set({ house: { ...e.house!, down: v } }))}
            <label className="field">
              <span className="fl">金利</span>
              <input inputMode="decimal" value={String(e.house.rate)} onChange={(x) => set({ house: { ...e.house!, rate: Number(x.target.value.replace(/[^\d.]/g, '')) || 0 } })} />
              <span className="suffix">%</span>
            </label>
            <label className="field">
              <span className="fl">返済期間</span>
              <input inputMode="numeric" value={String(e.house.years)} onChange={(x) => set({ house: { ...e.house!, years: Math.min(50, parseAmount(x.target.value)) || 35 } })} />
              <span className="suffix">年</span>
            </label>
            {money('なくなる家賃', e.house.rentNow, (v) => set({ house: { ...e.house!, rentNow: v } }))}
            <p className="form-note">毎月の返済 {yen(Math.round(loanPayment(e.house.price - e.house.down, e.house.rate, e.house.years)))}。なくなる家賃が0なら前提条件の家賃を使います。</p>
          </>
        )}
        {e.type === 'education' && e.education && (
          <>
            <label className="field">
              <span className="fl">子の誕生月</span>
              <input type="month" value={e.education.birth} onChange={(x) => x.target.value && set({ education: { ...e.education!, birth: x.target.value } })} />
            </label>
            <label className="field">
              <span className="fl">進路</span>
              <select value={e.education.plan} onChange={(x) => set({ education: { ...e.education!, plan: x.target.value as 'public' } })}>
                <option value="public">すべて公立(国公立大学)</option>
                <option value="mixed">高校まで公立・私立大学</option>
                <option value="private">すべて私立</option>
              </select>
            </label>
            <p className="form-note">総額の目安 {yen(educationTotals(e.education.birth, e.education.plan).total)}</p>
          </>
        )}
        {(e.type === 'parental_leave' || e.type === 'short_time') && (
          <>
            <label className="field">
              <span className="fl">対象</span>
              <select value={e.member || me} onChange={(x) => set({ member: x.target.value })}>
                <option value={me}>自分</option>
                <option value={partner}>{memberName(d.household, partner)}</option>
              </select>
            </label>
            <label className="field">
              <span className="fl">期間</span>
              <input inputMode="numeric" value={String(e.months || '')} onChange={(x) => set({ months: parseAmount(x.target.value) })} />
              <span className="suffix">か月</span>
            </label>
            <label className="field">
              <span className="fl">手取りの割合</span>
              <input inputMode="numeric" value={String(e.ratio ?? 100)} onChange={(x) => set({ ratio: Math.min(100, parseAmount(x.target.value)) })} />
              <span className="suffix">%</span>
            </label>
          </>
        )}
        {e.type !== 'education' && e.type !== 'parental_leave' && e.type !== 'short_time' && (
          <>
            {e.type !== 'house' && money(e.type === 'retirement' ? '一時的な支出(受取はマイナス)' : '一時的な支出', e.oneTime, (v) => set({ oneTime: v }), true)}
            {money('毎月の支出の増加', e.monthlyCost, (v) => set({ monthlyCost: v }))}
            {money('毎月の収入の増減', e.monthlyIncome, (v) => set({ monthlyIncome: v }), true)}
            <label className="field">
              <span className="fl">続く期間</span>
              <input inputMode="numeric" value={e.months ? String(e.months) : ''} placeholder="ずっと" onChange={(x) => set({ months: parseAmount(x.target.value) })} />
              <span className="suffix">か月</span>
            </label>
          </>
        )}
        {EVENT_HINT[e.type] && <p className="form-note">{EVENT_HINT[e.type]}</p>}
      </div>
      <div className="sheet-foot">
        {event && (
          <button
            className="btn danger"
            style={{ flex: 'none' }}
            onClick={() => {
              const ch = remove('event', event.id);
              close();
              undoToast(`${event.name}を削除しました`, () => undo([ch]));
            }}
          >
            削除
          </button>
        )}
        <button className="btn primary" onClick={commit}>
          {event ? '保存' : '追加'}
        </button>
      </div>
    </>
  );
}

/* ───────── 貯蓄目標 ───────── */

function Goals() {
  const d = useData();
  const goals = d.goal.filter((g) => !g.done);
  const done = d.goal.filter((g) => g.done);
  return (
    <div className="scroll" style={{ paddingBottom: 24 }}>
      {goals.length === 0 && (
        <div className="onboard">
          <p className="t">目的別に貯める</p>
          <p className="label">住宅購入資金、旅行、車、教育、緊急予備資金など。目標額と期日を決めると、毎月必要な積立額と達成予定日を計算します。</p>
          <div className="template-chips" style={{ padding: 0 }}>
            {['住宅購入資金', '旅行資金', '車購入資金', '教育資金', '緊急予備資金'].map((n) => (
              <button key={n} className="chip ghost" onClick={() => sheet.open(<GoalSheet preset={n} />, { label: '目標を追加', tall: true })}>
                <Icon name="plus" size={16} />
                {n}
              </button>
            ))}
          </div>
        </div>
      )}
      {goals.map((g) => (
        <GoalRow key={g.id} g={g} d={d} />
      ))}
      {done.length > 0 && <div className="section-h">達成済み</div>}
      {done.map((g) => (
        <GoalRow key={g.id} g={g} d={d} />
      ))}
    </div>
  );
}

function GoalRow({ g, d }: { g: Goal; d: AppData }) {
  const s = goalStatus(g, d);
  return (
    <button type="button" className="goal" onClick={() => sheet.open(<GoalSheet goal={g} />, { label: g.name, tall: true })}>
      <div className="goal-top">
        <span className="t">{g.name}</span>
        <span className="num">
          {yen(s.current)}
          <span className="muted" style={{ fontSize: 13 }}> / {yen(g.target)}</span>
        </span>
      </div>
      <Meter ratio={s.ratio} />
      <div className="goal-sub">
        <span className="num">
          <b style={{ color: 'var(--text)', fontWeight: 600 }}>{pct(s.ratio)}</b>
          {s.remaining > 0 && g.targetDate ? ` · 毎月 ${yen(s.neededMonthly)} 必要` : ''}
        </span>
        <span>{s.remaining === 0 ? '達成' : s.eta ? `${fmtMonth(s.eta)}に達成見込み` : '積立の実績なし'}</span>
      </div>
    </button>
  );
}

export function GoalSheet({ goal, preset }: { goal?: Goal; preset?: string }) {
  const d = useData();
  const { close } = useSheet();
  const [g, setG] = useState<Omit<Goal, 'createdAt' | 'updatedAt'>>(goal || { id: uid(), name: preset || '', target: 0, initial: 0, sort: d.goal.length });
  const [add, setAdd] = useState('');
  const [err, setErr] = useState('');
  const s = goal ? goalStatus(goal, d) : null;
  const txs = d.goalTx.filter((x) => x.goalId === g.id).sort((a, b) => b.date.localeCompare(a.date));
  const commit = () => {
    if (!g.name.trim() || !g.target) return setErr('名前と目標額を入力してください');
    const ch = save('goal', { ...g, name: g.name.trim() });
    close();
    undoToast(goal ? '目標を更新しました' : `${g.name}を追加しました`, () => undo([ch]));
  };
  return (
    <>
      <SheetHead title={goal ? goal.name : '貯蓄目標を追加'} />
      <div className="sheet-body">
        {goal && s && !goal.accountId && (
          <div style={{ padding: '0 16px 8px', display: 'grid', gap: 8 }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <input className="input-box" inputMode="numeric" placeholder="積み立てた額" value={commas(add)} onChange={(e) => setAdd(e.target.value.replace(/[^\d-]/g, ''))} aria-label="積み立てた額" />
              <button
                className="btn primary"
                onClick={() => {
                  const v = Math.round(Number(add) || 0);
                  if (!v) return;
                  const ch = save('goalTx', { id: uid(), goalId: goal.id, date: today(), amount: v });
                  setAdd('');
                  undoToast(`${goal.name}に${yen(v)}を積み立てました`, () => undo([ch]));
                }}
              >
                積み立てる
              </button>
            </div>
            <p className="label">引き出したときはマイナスの額を入れます。</p>
          </div>
        )}
        <label className="field">
          <span className="fl">名前</span>
          <input value={g.name} onChange={(e) => setG({ ...g, name: e.target.value })} maxLength={30} placeholder="例 旅行資金" />
        </label>
        <label className="field">
          <span className="fl">目標額</span>
          <input inputMode="numeric" value={g.target ? commas(g.target) : ''} onChange={(e) => setG({ ...g, target: parseAmount(e.target.value) })} />
          <span className="suffix">円</span>
        </label>
        <label className="field">
          <span className="fl">期日</span>
          <input type="date" value={g.targetDate || ''} onChange={(e) => setG({ ...g, targetDate: e.target.value || undefined })} />
        </label>
        <label className="field">
          <span className="fl">口座と連動</span>
          <select value={g.accountId || ''} onChange={(e) => setG({ ...g, accountId: e.target.value || undefined })}>
            <option value="">しない(積立を記録)</option>
            {d.account
              .filter((a) => a.type !== 'loan' && !a.archived)
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}の残高
                </option>
              ))}
          </select>
        </label>
        {!g.accountId && (
          <label className="field">
            <span className="fl">今ある額</span>
            <input inputMode="numeric" value={g.initial ? commas(g.initial) : ''} placeholder="0" onChange={(e) => setG({ ...g, initial: parseAmount(e.target.value) })} />
            <span className="suffix">円</span>
          </label>
        )}
        <label className="field">
          <span className="fl">毎月の積立予定</span>
          <input inputMode="numeric" value={g.monthly ? commas(g.monthly) : ''} placeholder="実績から計算" onChange={(e) => setG({ ...g, monthly: parseAmount(e.target.value) || undefined })} />
          <span className="suffix">円</span>
        </label>
        {goal && (
          <div className="field">
            <span className="fl">達成済みにする</span>
            <span style={{ flex: 1 }} />
            <Switch on={!!g.done} label="達成済みにする" onChange={(v) => setG({ ...g, done: v })} />
          </div>
        )}
        {err && <p className="form-error">{err}</p>}
        {s && (
          <p className="form-note">
            現在 {yen(s.current)}(達成率 {pct(s.ratio)})。{g.targetDate ? `期日まで毎月 ${yen(s.neededMonthly)} 必要。` : ''}
            {s.eta ? `今のペース(月${yen(Math.round(s.pace))})なら${fmtMonth(s.eta)}に達成。` : ''}
          </p>
        )}
        {txs.length > 0 && <div className="section-h">積立の記録</div>}
        {txs.slice(0, 20).map((x) => (
          <div key={x.id} className="row">
            <div className="main">
              <div className="t num">{x.date.replace(/-/g, '/')}</div>
            </div>
            <span className="v num">{yen(x.amount, { sign: true })}</span>
            <button
              className="icon-btn"
              aria-label="この積立を削除"
              onClick={() => {
                const ch = remove('goalTx', x.id);
                undoToast('積立の記録を削除しました', () => undo([ch]));
              }}
            >
              <Icon name="close" size={18} />
            </button>
          </div>
        ))}
      </div>
      <div className="sheet-foot">
        {goal && (
          <button
            className="btn danger"
            style={{ flex: 'none' }}
            onClick={() => {
              const ch = remove('goal', goal.id);
              close();
              undoToast(`${goal.name}を削除しました`, () => undo([ch]));
            }}
          >
            削除
          </button>
        )}
        <button className="btn primary" onClick={commit}>
          {goal ? '保存' : '追加'}
        </button>
      </div>
    </>
  );
}


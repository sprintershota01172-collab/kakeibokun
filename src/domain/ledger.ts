/**
 * 集計。画面はここで計算した値だけを表示する(画面側で足し算しない)。
 * 入力はすべて削除済みを除いた配列。
 */
import { addMonths, dateInMonth, daysInMonth, monthRange, today, ymOf } from './dates';
import { splitAmount } from './money';
import type {
  Account,
  Budget,
  Card,
  Goal,
  GoalTx,
  Household,
  MemberId,
  Settlement,
  Statement,
  Tx,
  Valuation,
  YM,
  YMD,
} from './types';

export interface Data {
  tx: Tx[];
  account: Account[];
  valuation: Valuation[];
  card: Card[];
  statement: Statement[];
  budget: Budget[];
  goal: Goal[];
  goalTx: GoalTx[];
  settlement: Settlement[];
  household: Household;
}

/* ───────── 月の収支 ───────── */

export interface MonthSummary {
  income: number;
  expense: number;
  net: number;
  /** 収支 ÷ 収入。収入0なら NaN */
  savingsRate: number;
  /** 貯蓄・投資へ回した額 */
  saved: number;
}

export function txOfMonth(tx: Tx[], ym: YM): Tx[] {
  return tx.filter((t) => t.date.startsWith(ym));
}

export function sumKind(tx: Tx[], kind: 'income' | 'expense'): number {
  let s = 0;
  for (const t of tx) if (t.kind === kind) s += t.amount;
  return s;
}

export function isSavingsAccount(a: Account | undefined): boolean {
  if (!a) return false;
  return !!a.savings || ['nisa', 'fund', 'stock_jp', 'stock_us'].includes(a.type);
}

export function savedInMonth(d: Pick<Data, 'tx' | 'account' | 'goal' | 'goalTx'>, ym: YM): number {
  const acc = new Map(d.account.map((a) => [a.id, a]));
  let s = 0;
  for (const t of d.tx) {
    if (t.kind !== 'transfer' || !t.date.startsWith(ym)) continue;
    const to = isSavingsAccount(acc.get(t.toAccountId || ''));
    const from = isSavingsAccount(acc.get(t.fromAccountId || ''));
    if (to && !from) s += t.amount;
    else if (from && !to) s -= t.amount;
  }
  const unlinked = new Set(d.goal.filter((g) => !g.accountId).map((g) => g.id));
  for (const g of d.goalTx) if (g.date.startsWith(ym) && unlinked.has(g.goalId)) s += g.amount;
  return s;
}

export function monthSummary(d: Pick<Data, 'tx' | 'account' | 'goal' | 'goalTx'>, ym: YM): MonthSummary {
  const m = txOfMonth(d.tx, ym);
  const income = sumKind(m, 'income');
  const expense = sumKind(m, 'expense');
  const net = income - expense;
  return { income, expense, net, savingsRate: income > 0 ? net / income : NaN, saved: savedInMonth(d, ym) };
}

export interface CategoryRow {
  id: string;
  name: string;
  amount: number;
  share: number;
  prev: number;
  lastYear: number;
  budget: number;
}

/** カテゴリー別の支出(または収入)と、前月・前年同月・予算 */
/** untilDay を渡すと、前月・前年同月は同じ日まで(月の途中どうしの比較)で集計する */
export function byCategory(d: Pick<Data, 'tx' | 'household' | 'budget'>, ym: YM, kind: 'expense' | 'income' = 'expense', untilDay?: number): CategoryRow[] {
  const sum = (m: YM, limit?: number) => {
    const r: Record<string, number> = {};
    for (const t of d.tx) {
      if (t.kind !== kind || !t.date.startsWith(m)) continue;
      if (limit && Number(t.date.slice(8, 10)) > limit) continue;
      r[t.category] = (r[t.category] || 0) + t.amount;
    }
    return r;
  };
  const cur = sum(ym);
  const prev = sum(addMonths(ym, -1), untilDay);
  const ly = sum(addMonths(ym, -12), untilDay);
  const budget = budgetFor(d.budget, ym);
  const total = Object.values(cur).reduce((a, b) => a + b, 0);
  const rows: CategoryRow[] = d.household.categories
    .filter((c) => c.kind === kind)
    .map((c) => ({
      id: c.id,
      name: c.name,
      amount: cur[c.id] || 0,
      share: total ? (cur[c.id] || 0) / total : 0,
      prev: prev[c.id] || 0,
      lastYear: ly[c.id] || 0,
      budget: kind === 'expense' ? budget?.byCategory[c.id] || 0 : 0,
    }));
  // 削除されたカテゴリーの明細も失わない
  for (const id of Object.keys(cur)) {
    if (!rows.some((r) => r.id === id)) {
      rows.push({ id, name: '未分類', amount: cur[id], share: total ? cur[id] / total : 0, prev: prev[id] || 0, lastYear: ly[id] || 0, budget: 0 });
    }
  }
  return rows.sort((a, b) => b.amount - a.amount || b.prev - a.prev);
}

/* ───────── 予算 ───────── */

export function budgetFor(budgets: Budget[], ym: YM): Budget | undefined {
  return budgets.find((b) => b.id === ym) || budgets.find((b) => b.id === 'default');
}

export interface BudgetPace {
  budget: number;
  spent: number;
  /** 消化率 */
  ratio: number;
  remaining: number;
  /** 残り日数(今日を含む) */
  daysLeft: number;
  /** 1日あたり使える額 */
  perDay: number;
  /** 日ごとの累計支出(確定分) */
  cumulative: number[];
  /** 月末の着地見込み */
  forecast: number;
  days: number;
  /** 表示している日(今月なら今日、過去なら月末) */
  dayIndex: number;
}

/**
 * 予算のペース。scheduled は今月これから引き落とされる定期支出の合計(見込みに加える)。
 * 見込み = 実績 + 予定の定期支出 + 変動費の1日平均 × 残り日数
 */
export function budgetPace(d: Pick<Data, 'tx' | 'budget'>, ym: YM, now: YMD = today(), scheduled = 0): BudgetPace {
  const b = budgetFor(d.budget, ym);
  const days = daysInMonth(ym);
  const curYM = ymOf(now);
  const dayIndex = ym < curYM ? days : ym > curYM ? 0 : Number(now.slice(8, 10));
  const daily = new Array(days).fill(0);
  let variableToDate = 0;
  for (const t of d.tx) {
    if (t.kind !== 'expense' || !t.date.startsWith(ym)) continue;
    const day = Number(t.date.slice(8, 10));
    daily[day - 1] += t.amount;
    if (!t.recurringId && day <= dayIndex) variableToDate += t.amount;
  }
  const cumulative: number[] = [];
  let acc = 0;
  for (let i = 0; i < days; i++) {
    acc += daily[i];
    cumulative.push(acc);
  }
  const spent = acc;
  const avg = dayIndex > 0 ? variableToDate / dayIndex : 0;
  const forecast = dayIndex >= days ? spent : Math.round(spent + scheduled + avg * (days - dayIndex));
  const budget = b?.total || 0;
  const daysLeft = ym < curYM ? 0 : ym > curYM ? days : days - dayIndex + 1;
  const remaining = budget - spent;
  return {
    budget,
    spent,
    ratio: budget ? spent / budget : NaN,
    remaining,
    daysLeft,
    perDay: daysLeft > 0 ? Math.max(0, Math.floor(remaining / daysLeft)) : 0,
    cumulative,
    forecast,
    days,
    dayIndex,
  };
}

/* ───────── 夫婦の精算 ───────── */

export interface MemberFlow {
  income: number;
  /** 個人の支出 */
  personal: number;
  /** 共有支出の負担分 */
  sharedBurden: number;
  /** 実際に支払った額(共有・個人の合計) */
  paid: number;
}

export function burdenOf(t: Pick<Tx, 'amount' | 'scope' | 'owner' | 'split'>, h: Pick<Household, 'defaultSplit'>): Record<MemberId, number> {
  if (t.scope === 'personal') return { [t.owner]: t.amount };
  return splitAmount(t.amount, t.split && Object.keys(t.split).length ? t.split : h.defaultSplit);
}

/**
 * 各メンバーの「立て替えている額」。正なら他のメンバーから受け取る側。
 * 支出: 支払った額 − 負担すべき額。収入(共有): 受け取るべき額 − 受け取った額。精算は支払った側を正にする。
 */
export function balances(tx: Tx[], settlements: Settlement[], h: Household, sharedFunds?: Set<string>): Record<MemberId, number> {
  const out: Record<MemberId, number> = {};
  for (const m of h.members) out[m.id] = 0;
  const add = (id: MemberId, v: number) => {
    out[id] = (out[id] || 0) + v;
  };
  for (const t of tx) {
    if (t.kind === 'transfer') continue;
    // 共通口座(や共通口座から引き落とされるカード)で払った共通の支出は、2人のお金から出ているので貸し借りにしない
    if (t.scope === 'shared' && sharedFunds && ((t.accountId && sharedFunds.has(t.accountId)) || (t.cardId && sharedFunds.has(t.cardId)))) continue;
    const burden = burdenOf(t, h);
    if (t.kind === 'expense') {
      add(t.paidBy, t.amount);
      for (const [id, v] of Object.entries(burden)) add(id, -v);
    } else {
      add(t.paidBy, -t.amount);
      for (const [id, v] of Object.entries(burden)) add(id, v);
    }
  }
  for (const s of settlements) {
    add(s.from, s.amount);
    add(s.to, -s.amount);
  }
  return out;
}

/** 共通の財布とみなす口座・カードのID(名義が「共通」の口座と、それを引き落とし口座にした/名義が共通のカード) */
export function sharedFundIds(accounts: Account[], cards: Card[]): Set<string> {
  const ids = new Set(accounts.filter((a) => a.owner === 'shared' && (a.type === 'bank' || a.type === 'cash')).map((a) => a.id));
  for (const c of cards) if (c.owner === 'shared' || (c.accountId && ids.has(c.accountId))) ids.add(c.id);
  return ids;
}

export interface SettlementPlan {
  from: MemberId;
  to: MemberId;
  amount: number;
}

/** 2人の場合の精算額。0なら精算不要 */
export function settlementPlan(bal: Record<MemberId, number>): SettlementPlan | null {
  const ids = Object.keys(bal);
  if (ids.length < 2) return null;
  const sorted = ids.slice().sort((a, b) => bal[b] - bal[a]);
  const creditor = sorted[0];
  const debtor = sorted[sorted.length - 1];
  const amount = Math.min(bal[creditor], -bal[debtor]);
  if (amount < 1) return null;
  return { from: debtor, to: creditor, amount: Math.round(amount) };
}

export function memberFlows(tx: Tx[], h: Household): Record<MemberId, MemberFlow> {
  const out: Record<MemberId, MemberFlow> = {};
  for (const m of h.members) out[m.id] = { income: 0, personal: 0, sharedBurden: 0, paid: 0 };
  const get = (id: MemberId) => (out[id] ||= { income: 0, personal: 0, sharedBurden: 0, paid: 0 });
  for (const t of tx) {
    if (t.kind === 'income') {
      if (t.scope === 'personal') get(t.owner).income += t.amount;
      else for (const [id, v] of Object.entries(burdenOf(t, h))) get(id).income += v;
    } else if (t.kind === 'expense') {
      get(t.paidBy).paid += t.amount;
      if (t.scope === 'personal') get(t.owner).personal += t.amount;
      else for (const [id, v] of Object.entries(burdenOf(t, h))) get(id).sharedBurden += v;
    }
  }
  return out;
}

/* ───────── クレジットカード ───────── */

/** その利用日の明細が締められる月 */
export function closingMonth(card: Pick<Card, 'closingDay'>, date: YMD): YM {
  const ym = ymOf(date);
  const closeDate = dateInMonth(ym, card.closingDay);
  return date <= closeDate ? ym : addMonths(ym, 1);
}

export function payMonthOf(card: Pick<Card, 'closingDay' | 'payMonthOffset'>, date: YMD): YM {
  return addMonths(closingMonth(card, date), card.payMonthOffset || 1);
}

export function payDateOf(card: Pick<Card, 'payDay'>, payMonth: YM): YMD {
  return dateInMonth(payMonth, card.payDay);
}

export interface Bill {
  cardId: string;
  payMonth: YM;
  payDate: YMD;
  /** 推定額(明細の合計) */
  estimated: number;
  /** 確定額(登録されていれば) */
  confirmed?: number;
  amount: number;
  /** 利用期間 */
  from: YMD;
  to: YMD;
  count: number;
  byMember: Record<MemberId, number>;
}

export function cycleRange(card: Pick<Card, 'closingDay' | 'payMonthOffset'>, payMonth: YM): { from: YMD; to: YMD } {
  const close = addMonths(payMonth, -(card.payMonthOffset || 1));
  const to = dateInMonth(close, card.closingDay);
  const prevClose = dateInMonth(addMonths(close, -1), card.closingDay);
  const d = new Date(prevClose + 'T12:00:00');
  d.setDate(d.getDate() + 1);
  const from = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return { from, to };
}

/** カードの請求(支払月ごと)。支出・収入(返金)の両方を反映 */
export function cardBills(card: Card, tx: Tx[], statements: Statement[], h: Household): Bill[] {
  const map = new Map<YM, Bill>();
  for (const t of tx) {
    if (t.cardId !== card.id || t.method !== 'card' || t.kind === 'transfer') continue;
    const pm = payMonthOf(card, t.date);
    let b = map.get(pm);
    if (!b) {
      const r = cycleRange(card, pm);
      b = { cardId: card.id, payMonth: pm, payDate: payDateOf(card, pm), estimated: 0, amount: 0, from: r.from, to: r.to, count: 0, byMember: {} };
      map.set(pm, b);
    }
    const sign = t.kind === 'expense' ? 1 : -1;
    b.estimated += sign * t.amount;
    b.count++;
    for (const [id, v] of Object.entries(burdenOf(t, h))) b.byMember[id] = (b.byMember[id] || 0) + sign * v;
  }
  for (const s of statements) {
    if (s.cardId !== card.id) continue;
    let b = map.get(s.payMonth);
    if (!b) {
      const r = cycleRange(card, s.payMonth);
      b = { cardId: card.id, payMonth: s.payMonth, payDate: payDateOf(card, s.payMonth), estimated: 0, amount: 0, from: r.from, to: r.to, count: 0, byMember: {} };
      map.set(s.payMonth, b);
    }
    b.confirmed = s.amount;
  }
  for (const b of map.values()) b.amount = b.confirmed ?? b.estimated;
  return [...map.values()].sort((a, b) => a.payMonth.localeCompare(b.payMonth));
}

/* ───────── 資産 ───────── */

export const ASSET_GROUPS: { key: 'cash' | 'invest' | 'other'; label: string; types: Account['type'][] }[] = [
  { key: 'cash', label: '現金・預金', types: ['bank', 'cash'] },
  { key: 'invest', label: '投資', types: ['nisa', 'fund', 'stock_jp', 'stock_us'] },
  { key: 'other', label: 'その他資産', types: ['other_asset'] },
];

export const ACCOUNT_TYPE_LABEL: Record<Account['type'], string> = {
  bank: '銀行預金',
  cash: '現金',
  nisa: 'NISA',
  fund: '投資信託',
  stock_jp: '国内株式',
  stock_us: '外国株式',
  other_asset: 'その他金融資産',
  loan: 'ローン',
};

export function lastValuation(vals: Valuation[], accountId: string, asOf: YMD): Valuation | undefined {
  let best: Valuation | undefined;
  for (const v of vals) {
    if (v.accountId !== accountId || v.date > asOf) continue;
    if (!best || v.date > best.date || (v.date === best.date && v.updatedAt > best.updatedAt)) best = v;
  }
  return best;
}

export interface Balance {
  value: number;
  principal?: number;
  /** 最後に確認した日 */
  asOf?: YMD;
  /** 確認後の明細から推定した部分があるか */
  estimated: boolean;
}

/**
 * 口座残高 = 最後に記録した残高 + その後の入出金(明細、振替、カード引き落とし)。
 * ローンは記録した残債をそのまま使う。
 */
export function accountBalance(a: Account, d: Pick<Data, 'tx' | 'valuation' | 'card' | 'statement' | 'household'>, asOf: YMD, billCache?: Map<string, Bill[]>): Balance {
  const v = lastValuation(d.valuation, a.id, asOf);
  const base = v?.date || '0000-00-00';
  let value = v?.value || 0;
  let principal = v?.principal;
  if (a.type === 'loan') return { value, asOf: v?.date, estimated: false };
  let moved = false;
  for (const t of d.tx) {
    if (t.date <= base || t.date > asOf) continue;
    if (t.kind === 'transfer') {
      if (t.toAccountId === a.id) {
        value += t.amount;
        if (principal !== undefined) principal += t.amount;
        moved = true;
      }
      if (t.fromAccountId === a.id) {
        value -= t.amount;
        if (principal !== undefined) principal -= t.amount;
        moved = true;
      }
    } else if (t.accountId === a.id && t.method !== 'card') {
      value += t.kind === 'income' ? t.amount : -t.amount;
      moved = true;
    }
  }
  // カードの引き落とし
  for (const c of d.card) {
    if (c.accountId !== a.id) continue;
    const bills = billCache?.get(c.id) || cardBills(c, d.tx, d.statement, d.household);
    for (const b of bills) {
      if (b.payDate > base && b.payDate <= asOf) {
        value -= b.amount;
        moved = true;
      }
    }
  }
  return { value, principal, asOf: v?.date, estimated: moved };
}

export interface NetWorth {
  assets: number;
  cash: number;
  invest: number;
  other: number;
  loans: number;
  cardUnpaid: number;
  liabilities: number;
  net: number;
  principal: number;
  /** 投資の評価損益(元本が分かる口座のみ) */
  gain: number;
}

export function netWorth(d: Data, asOf: YMD = today()): NetWorth {
  const billCache = new Map(d.card.map((c) => [c.id, cardBills(c, d.tx, d.statement, d.household)]));
  const r: NetWorth = { assets: 0, cash: 0, invest: 0, other: 0, loans: 0, cardUnpaid: 0, liabilities: 0, net: 0, principal: 0, gain: 0 };
  for (const a of d.account) {
    if (a.archived) continue;
    const b = accountBalance(a, d, asOf, billCache);
    if (a.type === 'loan') {
      r.loans += b.value;
      continue;
    }
    const g = ASSET_GROUPS.find((x) => x.types.includes(a.type))!.key;
    r[g] += b.value;
    if (g === 'invest' && b.principal !== undefined) {
      r.principal += b.principal;
      r.gain += b.value - b.principal;
    }
  }
  for (const c of d.card) {
    if (c.archived) continue;
    const bills = billCache.get(c.id)!;
    for (const b of bills) {
      // asOf 時点で利用済み(締め期間の開始が asOf 以前)かつ未引き落とし
      if (b.payDate > asOf && b.from <= asOf) {
        r.cardUnpaid += b.payMonth === payMonthOf(c, asOf) && b.to > asOf ? partialBill(c, d, b, asOf) : b.amount;
      }
    }
  }
  r.assets = r.cash + r.invest + r.other;
  r.liabilities = r.loans + r.cardUnpaid;
  r.net = r.assets - r.liabilities;
  return r;
}

function partialBill(c: Card, d: Data, b: Bill, asOf: YMD): number {
  if (b.confirmed !== undefined) return b.confirmed;
  let s = 0;
  for (const t of d.tx) {
    if (t.cardId !== c.id || t.method !== 'card' || t.kind === 'transfer' || t.date > asOf) continue;
    if (payMonthOf(c, t.date) !== b.payMonth) continue;
    s += t.kind === 'expense' ? t.amount : -t.amount;
  }
  return s;
}

export interface NetWorthPoint extends NetWorth {
  month: YM;
}

/** 月末時点の資産推移(今月は今日時点) */
export function netWorthHistory(d: Data, months: number, now: YMD = today()): NetWorthPoint[] {
  const cur = ymOf(now);
  return monthRange(addMonths(cur, -(months - 1)), cur).map((m) => {
    const asOf = m === cur ? now : dateInMonth(m, 31);
    return { month: m, ...netWorth(d, asOf) };
  });
}

/* ───────── 貯蓄目標 ───────── */

export interface GoalStatus {
  current: number;
  ratio: number;
  remaining: number;
  /** 期日までに毎月必要な額 */
  neededMonthly: number;
  /** 現在のペースで達成する月 */
  eta?: YM;
  /** 直近3か月の平均積立額 */
  pace: number;
}

export function goalStatus(g: Goal, d: Data, now: YMD = today()): GoalStatus {
  let current: number;
  const cur = ymOf(now);
  let pace = 0;
  if (g.accountId) {
    const a = d.account.find((x) => x.id === g.accountId);
    current = a ? accountBalance(a, d, now).value : 0;
    const before = a ? accountBalance(a, d, dateInMonth(addMonths(cur, -3), 31)).value : current;
    pace = Math.max(0, (current - before) / 3);
  } else {
    const txs = d.goalTx.filter((x) => x.goalId === g.id);
    current = g.initial + txs.reduce((s, x) => s + x.amount, 0);
    const since = dateInMonth(addMonths(cur, -3), 31);
    pace = Math.max(0, txs.filter((x) => x.date > since).reduce((s, x) => s + x.amount, 0) / 3);
  }
  if (g.monthly) pace = g.monthly;
  const remaining = Math.max(0, g.target - current);
  let neededMonthly = 0;
  if (g.targetDate) {
    const left = Math.max(1, (Number(g.targetDate.slice(0, 4)) - Number(cur.slice(0, 4))) * 12 + Number(g.targetDate.slice(5, 7)) - Number(cur.slice(5, 7)));
    neededMonthly = Math.ceil(remaining / left);
  }
  const eta = remaining === 0 ? cur : pace > 0 ? addMonths(cur, Math.ceil(remaining / pace)) : undefined;
  return { current, ratio: g.target ? Math.min(1, current / g.target) : 0, remaining, neededMonthly, eta, pace };
}

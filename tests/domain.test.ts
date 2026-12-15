import { describe, expect, it } from 'vitest';
import { classify } from '../src/domain/categories';
import { addMonths, dateInMonth } from '../src/domain/dates';
import { guessColumns, parseCSV, toImportRows } from '../src/domain/csv';
import {
  accountBalance,
  balances,
  sharedFundIds,
  budgetPace,
  byCategory,
  cardBills,
  closingMonth,
  monthSummary,
  netWorth,
  payMonthOf,
  settlementPlan,
  type Data,
} from '../src/domain/ledger';
import { defaultHousehold, migrateLegacy } from '../src/domain/migrate';
import { commas, splitAmount, yen, yenCompact } from '../src/domain/money';
import { dueRecurring } from '../src/domain/recurring';
import { defaultPlan, educationTotals, houseAffordability, loanPayment, simulate } from '../src/domain/simulation';
import type { Account, Card, Recurring, Tx } from '../src/domain/types';

const h = defaultHousehold();
let seq = 0;
const tx = (p: Partial<Tx>): Tx => ({
  id: 't' + ++seq,
  createdAt: 0,
  updatedAt: 0,
  kind: 'expense',
  date: '2026-12-10',
  amount: 1000,
  category: 'food',
  scope: 'shared',
  owner: 'm1',
  paidBy: 'm1',
  method: 'cash',
  ...p,
});
const data = (p: Partial<Data>): Data => ({
  tx: [],
  account: [],
  valuation: [],
  card: [],
  statement: [],
  budget: [],
  goal: [],
  goalTx: [],
  settlement: [],
  household: h,
  ...p,
});

describe('money', () => {
  it('formats yen with sign and minus', () => {
    expect(yen(1234567)).toBe('¥1,234,567');
    expect(yen(-500)).toBe('−¥500');
    expect(yen(300, { sign: true })).toBe('+¥300');
    expect(yenCompact(12_345_678)).toBe('1235万');
    expect(yenCompact(150_000_000)).toBe('1.5億');
  });
  it('splits without losing a yen', () => {
    const r = splitAmount(1001, { m1: 50, m2: 50 });
    expect(r.m1 + r.m2).toBe(1001);
    const r2 = splitAmount(999, { m1: 70, m2: 30 });
    expect(r2).toEqual({ m1: 699, m2: 300 });
  });
});

describe('dates', () => {
  it('clamps day to month end', () => {
    expect(dateInMonth('2027-02', 31)).toBe('2027-02-28');
    expect(addMonths('2026-12', 1)).toBe('2027-01');
    expect(addMonths('2027-01', -13)).toBe('2025-12');
  });
});

describe('month summary and categories', () => {
  it('excludes transfers from income and expense', () => {
    const d = data({
      tx: [
        tx({ kind: 'income', amount: 300000, category: 'salary' }),
        tx({ amount: 50000 }),
        tx({ kind: 'transfer', amount: 30000, category: 'transfer', fromAccountId: 'bank', toAccountId: 'nisa' }),
      ],
      account: [
        { id: 'bank', type: 'bank', name: '銀行', owner: 'shared', sort: 0, createdAt: 0, updatedAt: 0 },
        { id: 'nisa', type: 'nisa', name: 'NISA', owner: 'm1', sort: 1, createdAt: 0, updatedAt: 0 },
      ],
    });
    const s = monthSummary(d, '2026-12');
    expect(s.income).toBe(300000);
    expect(s.expense).toBe(50000);
    expect(s.net).toBe(250000);
    expect(s.saved).toBe(30000);
    expect(s.savingsRate).toBeCloseTo(250000 / 300000);
  });
  it('compares with previous month and last year', () => {
    const d = data({ tx: [tx({ amount: 3000 }), tx({ date: '2026-11-03', amount: 2000 }), tx({ date: '2025-12-03', amount: 1000 })] });
    const food = byCategory(d, '2026-12').find((r) => r.id === 'food')!;
    expect(food).toMatchObject({ amount: 3000, prev: 2000, lastYear: 1000, share: 1 });
  });
});

describe('budget pace', () => {
  it('forecasts month end from daily average and scheduled costs', () => {
    const d = data({
      tx: [tx({ date: '2026-12-01', amount: 10000 }), tx({ date: '2026-12-10', amount: 10000 })],
      budget: [{ id: 'default', total: 100000, byCategory: {}, createdAt: 0, updatedAt: 0 }],
    });
    const p = budgetPace(d, '2026-12', '2026-12-10', 50000);
    expect(p.spent).toBe(20000);
    expect(p.ratio).toBeCloseTo(0.2);
    expect(p.daysLeft).toBe(22);
    expect(p.perDay).toBe(Math.floor(80000 / 22));
    expect(p.forecast).toBe(20000 + 50000 + 2000 * 21);
    const past = budgetPace(d, '2026-11', '2026-12-10');
    expect(past.daysLeft).toBe(0);
  });
});

describe('couple settlement', () => {
  it('computes who owes whom from shared and personal spending', () => {
    const list = [
      tx({ amount: 10000, paidBy: 'm1' }), // 共通 50:50 → m1 が 5000 立替
      tx({ amount: 3000, paidBy: 'm2', split: { m1: 100, m2: 0 } }), // m2 が m1 の分 3000 立替
      tx({ amount: 2000, scope: 'personal', owner: 'm2', paidBy: 'm1' }), // m1 が m2 の個人分を立替
      tx({ amount: 999, scope: 'personal', owner: 'm1', paidBy: 'm1' }), // 自分の支出は影響なし
    ];
    const bal = balances(list, [], h);
    expect(bal.m1).toBe(5000 - 3000 + 2000);
    expect(bal.m1 + bal.m2).toBe(0);
    expect(settlementPlan(bal)).toEqual({ from: 'm2', to: 'm1', amount: 4000 });
    const after = balances(list, [{ id: 's', createdAt: 0, updatedAt: 0, date: '2026-12-11', from: 'm2', to: 'm1', amount: 4000 }], h);
    expect(settlementPlan(after)).toBeNull();
  });

  it('does not create debt for shared spending paid from the joint account or its card', () => {
    const joint: Account = { id: 'joint', name: '共通口座', type: 'bank', owner: 'shared', sort: 0, createdAt: 0, updatedAt: 0 };
    const own: Account = { id: 'own', name: '自分の口座', type: 'bank', owner: 'm1', sort: 1, createdAt: 0, updatedAt: 0 };
    const jointCard: Card = { id: 'jc', name: '家族カード', owner: 'm1', closingDay: 15, payDay: 10, payMonthOffset: 1, accountId: 'joint', sort: 0, createdAt: 0, updatedAt: 0 };
    const funds = sharedFundIds([joint, own], [jointCard]);
    expect([...funds].sort()).toEqual(['jc', 'joint']);
    const list = [
      tx({ amount: 98000, paidBy: 'm1', method: 'bank', accountId: 'joint' }),
      tx({ amount: 5000, paidBy: 'm1', method: 'card', cardId: 'jc' }),
      tx({ amount: 1000, paidBy: 'm1', method: 'bank', accountId: 'own' }),
    ];
    const bal = balances(list, [], h, funds);
    expect(bal.m1).toBe(500);
  });
});

describe('month-to-date comparison', () => {
  it('compares with the same days of the previous month', () => {
    const d = { tx: [tx({ date: '2026-11-05', amount: 1000 }), tx({ date: '2026-11-25', amount: 9000 }), tx({ date: '2026-12-03', amount: 2000 })], household: h, budget: [] };
    const full = byCategory(d, '2026-12').find((r) => r.id === 'food')!;
    const partial = byCategory(d, '2026-12', 'expense', 15).find((r) => r.id === 'food')!;
    expect(full.prev).toBe(10000);
    expect(partial.prev).toBe(1000);
  });

  it('formats amounts in inputs with separators', () => {
    expect(commas('1234567')).toBe('1,234,567');
    expect(commas('')).toBe('');
    expect(commas('-5000')).toBe('-5,000');
  });
});

describe('credit card cycles', () => {
  const card: Card = { id: 'c', name: 'カード', owner: 'shared', closingDay: 15, payDay: 10, payMonthOffset: 1, accountId: 'bank', sort: 0, createdAt: 0, updatedAt: 0 };
  const eom: Card = { ...card, id: 'e', closingDay: 31, payDay: 27 };
  it('assigns purchases to the right billing month', () => {
    expect(closingMonth(card, '2026-12-15')).toBe('2026-12');
    expect(closingMonth(card, '2026-12-16')).toBe('2027-01');
    expect(payMonthOf(card, '2026-12-16')).toBe('2027-02');
    expect(payMonthOf(eom, '2027-02-28')).toBe('2027-03');
  });
  it('estimates bills, honours confirmed amounts, and debits the bank once', () => {
    const list = [tx({ method: 'card', cardId: 'c', date: '2026-11-20', amount: 5000 }), tx({ method: 'card', cardId: 'c', date: '2026-12-01', amount: 3000 }), tx({ kind: 'income', method: 'card', cardId: 'c', date: '2026-12-02', amount: 1000, category: 'other_income' })];
    const bills = cardBills(card, list, [], h);
    expect(bills).toHaveLength(1);
    expect(bills[0]).toMatchObject({ payMonth: '2027-01', payDate: '2027-01-10', estimated: 7000, amount: 7000, from: '2026-11-16', to: '2026-12-15' });
    const confirmed = cardBills(card, list, [{ id: 's', cardId: 'c', payMonth: '2027-01', amount: 7100, createdAt: 0, updatedAt: 0 }], h);
    expect(confirmed[0].amount).toBe(7100);

    const bank: Account = { id: 'bank', type: 'bank', name: '銀行', owner: 'shared', sort: 0, createdAt: 0, updatedAt: 0 };
    const d = data({ tx: list, card: [card], account: [bank], valuation: [{ id: 'v', accountId: 'bank', date: '2026-12-31', value: 100000, createdAt: 0, updatedAt: 0 }] });
    expect(accountBalance(bank, d, '2027-01-09').value).toBe(100000);
    expect(accountBalance(bank, d, '2027-01-10').value).toBe(93000);
    // 支出は利用月に計上、引き落としは支出に数えない
    expect(monthSummary(d, '2027-01').expense).toBe(0);
    const nw = netWorth(d, '2027-01-01');
    expect(nw.cardUnpaid).toBe(7000);
    expect(nw.net).toBe(93000);
    expect(netWorth(d, '2027-01-10').cardUnpaid).toBe(0);
    expect(netWorth(d, '2027-01-10').net).toBe(93000);
  });
});

describe('recurring', () => {
  it('generates due entries once with deterministic ids', () => {
    const r: Recurring = { id: 'rent', name: '家賃', kind: 'expense', amount: 90000, category: 'housing', day: 27, scope: 'shared', owner: 'm1', paidBy: 'm1', method: 'bank', startMonth: '2026-10', active: true, createdAt: 0, updatedAt: 0 };
    const out = dueRecurring([r], () => false, '2026-12-15');
    expect(out.map((t) => t.id)).toEqual(['rec_rent_2026-10', 'rec_rent_2026-11']);
    const again = dueRecurring([r], (id) => id === 'rec_rent_2026-10', '2026-12-27');
    expect(again.map((t) => t.id)).toEqual(['rec_rent_2026-11', 'rec_rent_2026-12']);
  });
});

describe('auto classification', () => {
  it('uses learned keywords before the dictionary', () => {
    expect(classify('セブン-イレブン 東京駅店', h, 'expense')).toBe('food');
    expect(classify('ENEOS 世田谷', h, 'expense')).toBe('car');
    expect(classify('restaurant', h, 'expense')).toBeNull();
    expect(classify('セブン-イレブン', { ...h, learned: { 'セブンイレブン': 'daily' } }, 'expense')).toBe('daily');
  });
});

describe('csv import', () => {
  it('parses quoted cells and marks card debits in bank statements as transfers', () => {
    const csv = '日付,お取引内容,お引出し,お預入れ\r\n2026/12/01,"給与 ACME",,"350,000"\r\n2026/12/10,楽天カード,"84,000",\r\n2026/12/11,"ローソン ""駅前""",540,\r\n';
    const rows = parseCSV(csv);
    expect(rows[3][1]).toBe('ローソン "駅前"');
    const g = guessColumns(rows)!;
    const out = toImportRows(rows, g, h, [], 'bank');
    expect(out.map((r) => [r.kind, r.amount, r.category])).toEqual([
      ['income', 350000, 'salary'],
      ['transfer', 84000, 'transfer'],
      ['expense', 540, 'food'],
    ]);
    const dup = toImportRows(rows, g, h, [{ ...tx({}), importKey: out[2].importKey }], 'bank');
    expect(dup[2].duplicate).toBe(true);
  });
});

describe('legacy migration', () => {
  it('keeps every transaction and maps members, cards and categories', () => {
    const m = migrateLegacy(
      {
        tx: [
          { id: 'a', kind: 'expense', date: '2026-11-01', amount: 1200, cat: '外食', scope: 'shared', method: 'card1', paidBy: 'partner' },
          { id: 'repeat:r1:2026-12', kind: 'expense', date: '2026-12-01', amount: 80000, cat: '住居', scope: 'shared', method: 'cash', accountId: 'acc', paidBy: 'me', fixed: true },
        ],
        cards: [{ id: 'card1', name: '楽天', closingDay: 31, payDay: 27, payLag: 1 }],
        accounts: [{ id: 'acc', name: '三井住友', balance: 500000, asOf: '2026-11-30' }],
        recurring: [{ id: 'r1', name: '家賃', amount: 80000, day: 1, cat: '住居', scope: 'shared', method: 'cash', active: true }],
        budget: { month: 250000 },
        prefs: { fixedMe: 60 },
      },
      defaultHousehold(),
    )!;
    expect(m.tx).toHaveLength(2);
    expect(m.tx[0]).toMatchObject({ method: 'card', cardId: 'card1', paidBy: 'm2' });
    expect(m.household.categories.find((c) => c.id === m.tx[0].category)?.name).toBe('外食');
    expect(m.tx[1]).toMatchObject({ id: 'rec_r1_2026-12', recurringId: 'r1', category: 'housing', split: { m1: 60, m2: 40 }, method: 'bank' });
    expect(m.valuation[0]).toMatchObject({ accountId: 'acc', value: 500000 });
    expect(m.budget[0].total).toBe(250000);
  });
});

describe('simulation', () => {
  const members = h.members.map((m, i) => ({ ...m, birthYear: 1994 + i }));
  const plan = { ...defaultPlan(members), monthlyIncome: { m1: 300000, m2: 250000 }, annualBonus: 1200000, monthlyLiving: 330000, rent: 100000 };
  it('loan payment matches the annuity formula', () => {
    expect(loanPayment(35_000_000, 1, 35)).toBeCloseTo(98_800, -1);
  });
  it('grows assets with surplus and compounds investments', () => {
    const start = { month: '2026-12', cash: 3_000_000, invest: 2_000_000, debt: 0 };
    const r = simulate(start, { ...plan, horizonYears: 10 }, [], members, { returnRate: 3, incomeGrowth: 0, inflation: 0 });
    const surplus = 550000 + 100000 - 330000; // 月32万円
    const flat = 5_000_000 + surplus * 120;
    const end = r.points[120].net;
    expect(end).toBeGreaterThan(flat);
    expect(end).toBeLessThan(flat * 1.3);
    const zero = simulate(start, { ...plan, horizonYears: 10 }, [], members, { returnRate: 0, incomeGrowth: 0, inflation: 0 });
    expect(Math.round(zero.points[120].net)).toBe(flat);
  });
  it('applies house purchase, parental leave and detects shortfalls', () => {
    const start = { month: '2026-12', cash: 3_000_000, invest: 0, debt: 0 };
    const base = { id: 'x', createdAt: 0, updatedAt: 0, oneTime: 0, monthlyCost: 0, monthlyIncome: 0, months: 0, enabled: true };
    const house = { ...base, id: 'h', type: 'house' as const, name: '家', start: '2027-06', house: { price: 50_000_000, down: 2_000_000, rate: 1, years: 35, rentNow: 100000 } };
    const r = simulate(start, { ...plan, horizonYears: 5 }, [house], members, { returnRate: 0, incomeGrowth: 0, inflation: 0 });
    const june = r.points.find((p) => p.month === '2027-06')!;
    expect(june.debt).toBeLessThan(48_000_000);
    expect(june.debt).toBeGreaterThan(47_900_000);
    const leave = { ...base, id: 'l', type: 'parental_leave' as const, name: '育休', start: '2027-01', months: 12, member: 'm2', ratio: 0 };
    const r2 = simulate(start, { ...plan, monthlyLiving: 650000, horizonYears: 5 }, [leave], members, { returnRate: 0, incomeGrowth: 0, inflation: 0 });
    expect(r2.shortfall).toBeDefined();
  });
  it('education totals and affordability are in sane ranges', () => {
    const e = educationTotals('2027-05', 'public');
    expect(e.entryMonth).toBe('2046-04');
    expect(e.total).toBeGreaterThan(5_000_000);
    expect(e.total).toBeLessThan(12_000_000);
    const a = houseAffordability(plan, members, 5_000_000);
    expect(a.payment).toBe(Math.round((550000 + 100000) * 0.25));
    expect(a.price).toBeGreaterThan(40_000_000);
  });
});

describe('receipt parsing', () => {
  it('reads total, date and store name from OCR text', async () => {
    const { parseReceipt } = await import('../src/domain/receipt');
    const r = parseReceipt('ライ フ 中 野 店\n2026年12月14日 18:32\n牛乳 ¥238\n食パン ¥168\n合 計 ¥680\nお預り ¥1,000\nお釣り ¥320', new Date('2026-12-15'));
    expect(r.amount).toBe(680);
    expect(r.date).toBe('2026-12-14');
    expect(r.store).toBe('ライフ中野店');
  });
});

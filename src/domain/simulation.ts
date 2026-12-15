/**
 * ライフプランのシミュレーション。月単位で資金の流れを積み上げる。
 * 金額は「今の価値」で入力し、物価上昇率でふくらませて計算する。
 * 住宅などの不動産は資産に含めない(金融資産とローン残高だけを見る)。
 */
import { addMonths, monthDiff, parseYM } from './dates';
import type { LifeEvent, Member, MemberId, PlanAssumptions, ScenarioParams, YM } from './types';

export type ScenarioKey = 'optimistic' | 'standard' | 'cautious';
export const SCENARIOS: { key: ScenarioKey; label: string }[] = [
  { key: 'optimistic', label: '楽観' },
  { key: 'standard', label: '標準' },
  { key: 'cautious', label: '慎重' },
];

export interface StartState {
  month: YM;
  /** 現金・預金(その他資産を含む) */
  cash: number;
  invest: number;
  /** ローン残高とカード未払金 */
  debt: number;
}

export interface SimPoint {
  month: YM;
  cash: number;
  invest: number;
  debt: number;
  net: number;
  /** 金融資産(預金+投資)。ローンは引かない */
  fin: number;
  income: number;
  expense: number;
}

export interface SimResult {
  points: SimPoint[];
  /** 資金が最初にマイナスになる月 */
  shortfall?: YM;
}

/** 教育費の目安(年額、今の価値)。文部科学省「子供の学習費調査」(令和3年度)などを丸めた値 */
export const EDUCATION_COST = {
  kinder: { public: 165_000, private: 309_000 },
  elementary: { public: 353_000, private: 1_667_000 },
  junior: { public: 539_000, private: 1_436_000 },
  high: { public: 513_000, private: 1_054_000 },
  univ: { public: 540_000, private: 950_000 },
  univEntry: { public: 282_000, private: 250_000 },
};

type Plan = 'public' | 'mixed' | 'private';

function stageCost(age: number, plan: Plan): number {
  const pick = (k: keyof typeof EDUCATION_COST, univ = false) => {
    const pub = EDUCATION_COST[k].public;
    const pri = EDUCATION_COST[k].private;
    if (plan === 'public') return pub;
    if (plan === 'private') return pri;
    return univ ? pri : pub; // 高校まで公立、大学は私立
  };
  if (age >= 3 && age <= 5) return pick('kinder');
  if (age >= 6 && age <= 11) return pick('elementary');
  if (age >= 12 && age <= 14) return pick('junior');
  if (age >= 15 && age <= 17) return pick('high');
  if (age >= 18 && age <= 21) return pick('univ', true);
  return 0;
}

/** 教育費の月額(今の価値)と、大学入学の月の一時金 */
export function educationAt(birth: YM, plan: Plan, month: YM): { monthly: number; oneTime: number } {
  const m = monthDiff(birth, month);
  if (m < 0) return { monthly: 0, oneTime: 0 };
  // 学年は4月始まり。誕生月から学齢を求める
  const [by, bm] = parseYM(birth);
  const [y, mo] = parseYM(month);
  const schoolYear = mo >= 4 ? y : y - 1;
  const birthSchoolYear = bm >= 4 ? by : by - 1; // 4/2〜翌4/1生まれを同学年とみなす近似
  const age = schoolYear - birthSchoolYear - 1; // 4月時点の満年齢に相当
  const monthly = stageCost(age, plan) / 12;
  const univPlan = plan === 'public' ? 'public' : 'private';
  const oneTime = age === 18 && mo === 4 ? EDUCATION_COST.univEntry[univPlan] : 0;
  return { monthly, oneTime };
}

/** 教育費の総額と、18歳(大学入学)までに準備したい額 */
export function educationTotals(birth: YM, plan: Plan): { total: number; univ: number; entryMonth: YM } {
  let total = 0;
  let univ = 0;
  const [by, bm] = parseYM(birth);
  const birthSchoolYear = bm >= 4 ? by : by - 1;
  const entryMonth: YM = `${birthSchoolYear + 19}-04`;
  for (let i = 0; i < 23 * 12; i++) {
    const m = addMonths(birth, i);
    const e = educationAt(birth, plan, m);
    total += e.monthly + e.oneTime;
    if (m >= entryMonth) univ += e.monthly + e.oneTime;
  }
  return { total: Math.round(total), univ: Math.round(univ), entryMonth };
}

/** 元利均等返済の毎月の返済額 */
export function loanPayment(principal: number, ratePct: number, years: number): number {
  const n = years * 12;
  if (n <= 0 || principal <= 0) return 0;
  const r = ratePct / 100 / 12;
  if (r === 0) return principal / n;
  return (principal * r) / (1 - Math.pow(1 + r, -n));
}

/** 毎月の返済額から借りられる額 */
export function loanPrincipal(payment: number, ratePct: number, years: number): number {
  const n = years * 12;
  const r = ratePct / 100 / 12;
  if (r === 0) return payment * n;
  return (payment * (1 - Math.pow(1 + r, -n))) / r;
}

export const HOUSE_FEE_RATE = 0.07;

function eventActive(e: LifeEvent, month: YM): boolean {
  if (!e.enabled || e.deleted) return false;
  const d = monthDiff(e.start, month);
  return d >= 0 && (e.months <= 0 || d < e.months);
}

function memberAge(m: Member | undefined, month: YM): number | undefined {
  if (!m?.birthYear) return undefined;
  return parseYM(month)[0] - m.birthYear;
}

export function simulate(
  start: StartState,
  plan: PlanAssumptions,
  events: LifeEvent[],
  members: Member[],
  sc: ScenarioParams,
): SimResult {
  const points: SimPoint[] = [];
  let cash = start.cash;
  let invest = start.invest;
  let debt = start.debt;
  let shortfall: YM | undefined;
  const monthlyReturn = Math.pow(1 + sc.returnRate / 100, 1 / 12) - 1;
  const months = plan.horizonYears * 12;
  const houses = events.filter((e) => e.type === 'house' && e.house && e.enabled && !e.deleted);
  const loans = new Map<string, { balance: number; payment: number; rate: number }>();
  const incomeTotal = members.reduce((s, m) => s + (plan.monthlyIncome[m.id] || 0), 0);

  points.push({ month: start.month, cash, invest, debt, net: cash + invest - debt, fin: cash + invest, income: 0, expense: 0 });

  for (let i = 1; i <= months; i++) {
    const month = addMonths(start.month, i);
    const years = i / 12;
    const infl = Math.pow(1 + sc.inflation / 100, years);
    const grow = Math.pow(1 + sc.incomeGrowth / 100, Math.floor(years));

    // 収入
    let income = 0;
    let retired = 0;
    let workingWeight = 0;
    for (const m of members) {
      const base = plan.monthlyIncome[m.id] || 0;
      const age = memberAge(m, month);
      if (age !== undefined && age >= plan.retireAge) {
        retired++;
        continue;
      }
      let factor = 1;
      for (const e of events) {
        if ((e.type === 'parental_leave' || e.type === 'short_time') && e.member === m.id && eventActive(e, month)) {
          factor = Math.min(factor, (e.ratio ?? 100) / 100);
        }
      }
      income += base * grow * factor;
      workingWeight += incomeTotal ? (base / incomeTotal) * factor : 0;
    }
    income += (plan.annualBonus / 12) * grow * workingWeight;
    if (members.length && retired) income += plan.pensionMonthly * infl * (retired / members.length);

    // 支出
    const allRetired = members.length > 0 && retired === members.length;
    let living = (allRetired ? plan.retireLiving : plan.monthlyLiving) * infl;
    let expense = 0;
    let oneTime = 0;

    for (const e of events) {
      if (!e.enabled || e.deleted) continue;
      if (e.start === month) oneTime += e.oneTime * (e.type === 'retirement' ? 1 : infl);
      if (e.type === 'education' && e.education) {
        const ed = educationAt(e.education.birth, e.education.plan, month);
        expense += ed.monthly * infl;
        oneTime += ed.oneTime * infl;
      }
      if (eventActive(e, month)) {
        expense += e.monthlyCost * infl;
        income += e.monthlyIncome;
      }
    }

    // 住宅: 購入月に頭金と諸費用、以後はローン返済。家賃はなくなる
    for (const h of houses) {
      const hp = h.house!;
      if (h.start === month) {
        const price = hp.price;
        oneTime += hp.down + price * HOUSE_FEE_RATE;
        const principal = Math.max(0, price - hp.down);
        loans.set(h.id, { balance: principal, payment: loanPayment(principal, hp.rate, hp.years), rate: hp.rate });
        debt += principal;
      }
      if (month >= h.start) living -= (hp.rentNow || plan.rent) * infl;
    }
    living = Math.max(0, living);
    for (const loan of loans.values()) {
      if (loan.balance <= 0) continue;
      const interest = loan.balance * (loan.rate / 100 / 12);
      const pay = Math.min(loan.payment, loan.balance + interest);
      loan.balance -= pay - interest;
      debt -= pay - interest;
      expense += pay;
    }

    expense += living;
    const surplus = income - expense - oneTime;

    // 余剰は一部を投資へ。不足は現金から、現金が尽きたら投資を取り崩す
    invest *= 1 + monthlyReturn;
    if (surplus >= 0) {
      const toInvest = cash >= plan.emergencyFund ? surplus * (plan.investRatio / 100) : 0;
      invest += toInvest;
      cash += surplus - toInvest;
    } else {
      cash += surplus;
    }
    if (cash < 0 && invest > 0) {
      const take = Math.min(invest, -cash);
      invest -= take;
      cash += take;
    }
    if (cash + invest < 0 && !shortfall) shortfall = month;
    debt = Math.max(0, debt);
    points.push({ month, cash, invest, debt, net: cash + invest - debt, fin: cash + invest, income, expense: expense + oneTime });
  }
  return { points, shortfall };
}

export function simulateAll(start: StartState, plan: PlanAssumptions, events: LifeEvent[], members: Member[]): Record<ScenarioKey, SimResult> {
  return {
    optimistic: simulate(start, plan, events, members, plan.scenarios.optimistic),
    standard: simulate(start, plan, events, members, plan.scenarios.standard),
    cautious: simulate(start, plan, events, members, plan.scenarios.cautious),
  };
}

/** n年後の金融資産(預金+投資) */
export function valueAtYears(r: SimResult, years: number): number | undefined {
  return r.points[years * 12]?.fin;
}

/* ───────── 指標 ───────── */

export function monthlyTakeHome(plan: PlanAssumptions, members: Member[]): number {
  return members.reduce((s, m) => s + (plan.monthlyIncome[m.id] || 0), 0) + plan.annualBonus / 12;
}

/** 毎月の貯蓄可能額 = 手取り(ボーナスを月割り) − 生活費 */
export function monthlySavingCapacity(plan: PlanAssumptions, members: Member[]): number {
  return Math.round(monthlyTakeHome(plan, members) - plan.monthlyLiving);
}

export interface Affordability {
  price: number;
  loan: number;
  down: number;
  payment: number;
  rate: number;
  years: number;
}

/**
 * 住宅購入可能額。返済額を手取りの25%以内とし、頭金は生活防衛資金を残した現金から出す。
 * 価格には諸費用(7%)を含めない。
 */
export function houseAffordability(plan: PlanAssumptions, members: Member[], cashNow: number, rate = 1.0, years = 35, burden = 0.25): Affordability {
  const payment = Math.round(monthlyTakeHome(plan, members) * burden);
  const loan = Math.round(loanPrincipal(payment, rate, years));
  const down = Math.max(0, Math.round(cashNow - plan.emergencyFund));
  const price = Math.max(0, Math.round((loan + down) / (1 + HOUSE_FEE_RATE)));
  return { price, loan, down, payment, rate, years };
}

export interface LeaveImpact {
  eventId: string;
  name: string;
  normal: number;
  during: number;
}

/** 育休・時短中の毎月の収支(今の価値) */
export function leaveImpacts(plan: PlanAssumptions, events: LifeEvent[], members: Member[]): LeaveImpact[] {
  const normalIncome = monthlyTakeHome(plan, members);
  const normal = normalIncome - plan.monthlyLiving;
  return events
    .filter((e) => (e.type === 'parental_leave' || e.type === 'short_time') && e.enabled && !e.deleted)
    .map((e) => {
      const base = plan.monthlyIncome[e.member || ''] || 0;
      const lost = base * (1 - (e.ratio ?? 100) / 100);
      const bonusShare = monthlyTakeHome(plan, members) - members.reduce((s, m) => s + (plan.monthlyIncome[m.id] || 0), 0);
      const total = members.reduce((s, m) => s + (plan.monthlyIncome[m.id] || 0), 0) || 1;
      const lostBonus = bonusShare * (base / total) * (1 - (e.ratio ?? 100) / 100);
      const during = normal - lost - lostBonus + e.monthlyIncome - e.monthlyCost;
      return { eventId: e.id, name: e.name, normal: Math.round(normal), during: Math.round(during) };
    });
}

/** 利回り別の資産予測(標準シナリオの他の前提はそのまま) */
export function returnSensitivity(start: StartState, plan: PlanAssumptions, events: LifeEvent[], members: Member[], rates = [0, 1, 3, 5, 7], years = [10, 20]): { rate: number; values: number[] }[] {
  return rates.map((rate) => {
    const r = simulate(start, plan, events, members, { ...plan.scenarios.standard, returnRate: rate });
    return { rate, values: years.map((y) => Math.round(valueAtYears(r, Math.min(y, plan.horizonYears)) ?? 0)) };
  });
}

export interface RetirementCheck {
  /** 年上のメンバーが退職する月 */
  month?: YM;
  /** その時点の資産(標準) */
  assets?: number;
  /** 95歳までに必要な老後資金(今の価値) */
  needed: number;
}

export function retirementCheck(plan: PlanAssumptions, members: Member[], standard: SimResult): RetirementCheck {
  const years = members.filter((m) => m.birthYear).map((m) => m.birthYear! + plan.retireAge);
  const needed = Math.max(0, (plan.retireLiving - plan.pensionMonthly) * 12 * (95 - plan.retireAge));
  if (!years.length) return { needed };
  const month: YM = `${Math.min(...years)}-04`;
  const p = standard.points.find((x) => x.month === month);
  return { month, assets: p?.net, needed };
}

export function defaultPlan(members: Member[], id = 'plan'): PlanAssumptions {
  const now = Date.now();
  const income: Record<MemberId, number> = {};
  for (const m of members) income[m.id] = 0;
  return {
    id,
    createdAt: now,
    updatedAt: now,
    monthlyIncome: income,
    annualBonus: 0,
    monthlyLiving: 0,
    rent: 0,
    investRatio: 50,
    emergencyFund: 1_000_000,
    retireAge: 65,
    pensionMonthly: 220_000,
    retireLiving: 260_000,
    horizonYears: 30,
    scenarios: {
      optimistic: { returnRate: 5, incomeGrowth: 2, inflation: 1 },
      standard: { returnRate: 3, incomeGrowth: 1, inflation: 1.5 },
      cautious: { returnRate: 1, incomeGrowth: 0, inflation: 2 },
    },
    auto: true,
  };
}

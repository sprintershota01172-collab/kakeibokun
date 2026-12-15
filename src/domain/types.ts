/**
 * データモデル。すべてのレコードは「コレクション + ID + 更新時刻 + 削除フラグ」を持ち、
 * 同期はレコード単位の最終更新優先(LWW)で行う。金額はすべて円の整数。
 */

export type MemberId = string;
export type YMD = string; // 'YYYY-MM-DD'
export type YM = string; // 'YYYY-MM'

export interface Base {
  id: string;
  /** 最終更新(ミリ秒)。同期の勝敗を決める */
  updatedAt: number;
  createdAt: number;
  deleted?: boolean;
  /** 最後に変更したメンバー */
  by?: MemberId;
}

export type TxKind = 'expense' | 'income' | 'transfer';
export type Scope = 'shared' | 'personal';
export type PayMethod = 'cash' | 'bank' | 'card' | 'other';

/** 共有支出の負担割合。メンバーID → 割合(合計100) */
export type Split = Record<MemberId, number>;

export interface Tx extends Base {
  kind: TxKind;
  date: YMD;
  amount: number;
  category: string; // カテゴリーID。振替は 'transfer'
  memo?: string;
  /** 共有の家計か、個人の支出か */
  scope: Scope;
  /** 個人の支出・収入の持ち主 */
  owner: MemberId;
  /** 実際に支払った(受け取った)人 */
  paidBy: MemberId;
  /** 共有支出の負担割合。未指定なら世帯の既定割合 */
  split?: Split;
  method: PayMethod;
  /** 現金・口座払いの口座 */
  accountId?: string;
  /** カード払いのカード */
  cardId?: string;
  /** 振替: 移動元と移動先 */
  fromAccountId?: string;
  toAccountId?: string;
  /** 貯蓄目標への積立と紐づける */
  goalId?: string;
  recurringId?: string;
  /** 取り込み元(重複判定用) */
  importKey?: string;
  /** 自分の端末だけに保存し、同期しない */
  private?: boolean;
}

export type AccountType =
  | 'bank'
  | 'cash'
  | 'nisa'
  | 'fund'
  | 'stock_jp'
  | 'stock_us'
  | 'other_asset'
  | 'loan';

export interface Account extends Base {
  name: string;
  type: AccountType;
  owner: MemberId | 'shared';
  /** 貯蓄・投資の口座か(今月の貯蓄額の判定に使う) */
  savings?: boolean;
  sort: number;
  archived?: boolean;
  /** 将来の金融機関API連携用 */
  provider?: { kind: string; externalId: string };
}

/** 口座の残高・評価額の記録 */
export interface Valuation extends Base {
  accountId: string;
  date: YMD;
  /** 残高または評価額(ローンは残債を正の数で) */
  value: number;
  /** 投資の元本(入金額の累計) */
  principal?: number;
}

export interface Card extends Base {
  name: string;
  owner: MemberId | 'shared';
  /** 締め日 1〜31(31は月末) */
  closingDay: number;
  /** 支払日 1〜31 */
  payDay: number;
  /** 締め日の何か月後に支払うか(1=翌月) */
  payMonthOffset: number;
  /** 引き落とし口座 */
  accountId?: string;
  limit?: number;
  sort: number;
  archived?: boolean;
}

/** カード請求の確定額(推定値を上書きする) */
export interface Statement extends Base {
  cardId: string;
  payMonth: YM;
  amount: number;
}

export interface Recurring extends Base {
  name: string;
  kind: TxKind;
  amount: number;
  category: string;
  day: number;
  scope: Scope;
  owner: MemberId;
  paidBy: MemberId;
  split?: Split;
  method: PayMethod;
  accountId?: string;
  cardId?: string;
  fromAccountId?: string;
  toAccountId?: string;
  startMonth: YM;
  endMonth?: YM;
  active: boolean;
}

/** 月予算。id は 'default' または 'YYYY-MM'(その月だけ上書き) */
export interface Budget extends Base {
  total: number;
  byCategory: Record<string, number>;
}

export interface Goal extends Base {
  name: string;
  target: number;
  targetDate?: YMD;
  /** 開始時点ですでに貯まっている額 */
  initial: number;
  /** 口座と紐づける場合は口座残高を現在額とする */
  accountId?: string;
  /** 予定している毎月の積立額 */
  monthly?: number;
  sort: number;
  done?: boolean;
}

export interface GoalTx extends Base {
  goalId: string;
  date: YMD;
  amount: number;
  memo?: string;
}

/** 夫婦間の精算の記録: from が to に amount を支払った */
export interface Settlement extends Base {
  date: YMD;
  from: MemberId;
  to: MemberId;
  amount: number;
  memo?: string;
}

export type LifeEventType =
  | 'wedding'
  | 'honeymoon'
  | 'house'
  | 'car'
  | 'birth'
  | 'parental_leave'
  | 'short_time'
  | 'education'
  | 'insurance'
  | 'retirement'
  | 'custom';

export interface LifeEvent extends Base {
  type: LifeEventType;
  name: string;
  /** 開始月 */
  start: YM;
  /** 一時的な支出(正)・収入(負) */
  oneTime: number;
  /** 毎月の支出の増減(正で支出増) */
  monthlyCost: number;
  /** 毎月の手取り収入の増減(負で減収) */
  monthlyIncome: number;
  /** 継続月数(0は期限なし) */
  months: number;
  /** 対象メンバー(育休、時短、老後) */
  member?: MemberId;
  /** 住宅: 価格、頭金、金利、年数 */
  house?: { price: number; down: number; rate: number; years: number; rentNow: number };
  /** 教育: 子の誕生月と進路 */
  education?: { birth: YM; plan: 'public' | 'mixed' | 'private' };
  /** 育休・時短: 手取りに対する割合(%) */
  ratio?: number;
  enabled: boolean;
}

export interface Member {
  id: MemberId;
  name: string;
  /** 誕生年(ライフプラン用) */
  birthYear?: number;
}

export interface Category {
  id: string;
  name: string;
  kind: 'expense' | 'income';
  /** 固定費になりやすいか(分析での区分) */
  fixed?: boolean;
  hidden?: boolean;
  sort: number;
}

export interface Household extends Base {
  name: string;
  members: Member[];
  /** 共有支出の既定の負担割合 */
  defaultSplit: Split;
  categories: Category[];
  /** 自動分類の学習結果: メモのキーワード → カテゴリーID */
  learned: Record<string, string>;
}

export interface ScenarioParams {
  /** 投資の年利回り(%) */
  returnRate: number;
  /** 手取りの年上昇率(%) */
  incomeGrowth: number;
  /** 物価上昇率(%) */
  inflation: number;
}

export interface PlanAssumptions extends Base {
  /** 毎月の手取り収入(メンバー別) */
  monthlyIncome: Record<MemberId, number>;
  /** 年間のボーナス手取り合計 */
  annualBonus: number;
  /** 毎月の生活費(住居費を含む) */
  monthlyLiving: number;
  /** 現在の家賃(住宅購入で置き換わる) */
  rent: number;
  /** 余剰資金のうち投資に回す割合(%) */
  investRatio: number;
  /** 生活防衛資金として現金で残す額 */
  emergencyFund: number;
  /** 退職年齢 */
  retireAge: number;
  /** 年金(世帯・月額、現在価値) */
  pensionMonthly: number;
  /** 老後の生活費(月額、現在価値) */
  retireLiving: number;
  horizonYears: number;
  scenarios: { optimistic: ScenarioParams; standard: ScenarioParams; cautious: ScenarioParams };
  /** 実績から自動で埋めた値か(ユーザーが編集すると false) */
  auto: boolean;
}

export interface Collections {
  tx: Tx;
  account: Account;
  valuation: Valuation;
  card: Card;
  statement: Statement;
  recurring: Recurring;
  budget: Budget;
  goal: Goal;
  goalTx: GoalTx;
  settlement: Settlement;
  event: LifeEvent;
  household: Household;
  plan: PlanAssumptions;
}

export type CollectionName = keyof Collections;

export const COLLECTIONS: CollectionName[] = [
  'tx',
  'account',
  'valuation',
  'card',
  'statement',
  'recurring',
  'budget',
  'goal',
  'goalTx',
  'settlement',
  'event',
  'household',
  'plan',
];

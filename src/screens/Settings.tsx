import { useEffect, useMemo, useState } from 'react';
import { exportTx, decodeBytes, guessColumns, parseCSV, toImportRows, type ImportRow } from '../domain/csv';
import { fmtYMDLong, today } from '../domain/dates';
import { yen } from '../domain/money';
import type { Category } from '../domain/types';
import { exportBackup, isBackup, listBackups, partnerOf, restoreBackup, store, uid, undo, updateHousehold, useData, useLocal } from '../store/app';
import type { BackupEntry } from '../store/db';
import { setLocal } from '../store/local';
import { b64, decryptWithPassword, encryptWithPassword, hashSecret, randomBytes } from '../sync/crypto';
import * as sync from '../sync/manager';
import { categoryName } from '../ui/format';
import { Icon } from '../ui/icons';
import { Seg, SheetHead, Switch, toast, undoToast, useSheet } from '../ui/kit';

type Page = 'main' | 'sync' | 'members' | 'categories' | 'import' | 'backup' | 'security' | 'about';

export function SettingsSheet({ page: initial = 'main' }: { page?: Page }) {
  const [page, setPage] = useState<Page>(initial);
  const back = () => setPage('main');
  switch (page) {
    case 'sync':
      return <SyncPage onBack={back} />;
    case 'members':
      return <MembersPage onBack={back} />;
    case 'categories':
      return <CategoriesPage onBack={back} />;
    case 'import':
      return <ImportPage onBack={back} />;
    case 'backup':
      return <BackupPage onBack={back} />;
    case 'security':
      return <SecurityPage onBack={back} />;
    case 'about':
      return <AboutPage onBack={back} />;
    default:
      return <MainPage go={setPage} />;
  }
}

function MainPage({ go }: { go: (p: Page) => void }) {
  const d = useData();
  const local = useLocal();
  const status = sync.useSyncStatus();
  const item = (p: Page, title: string, sub: string) => (
    <button type="button" className="row two tap" onClick={() => go(p)}>
      <div className="main">
        <div className="t">{title}</div>
        <div className="s">{sub}</div>
      </div>
      <span className="chev">
        <Icon name="right" size={18} />
      </span>
    </button>
  );
  return (
    <>
      <SheetHead title="設定" />
      <div className="sheet-body">
        {item('sync', '夫婦で共有・同期', status.state === 'off' ? 'この端末だけに保存しています' : local.sync?.email ? `${local.sync.email} でログイン中` : '設定済み')}
        {item('members', '家族と負担割合', `${d.household.members.map((m) => m.name).join('・')} / 共通 ${d.household.defaultSplit[d.household.members[0].id]}:${d.household.defaultSplit[d.household.members[1]?.id] ?? 0}`)}
        {item('categories', 'カテゴリー', `${d.household.categories.filter((c) => !c.hidden).length}件`)}
        {item('import', 'CSVの取り込み・書き出し', '銀行・カードの明細、表計算ソフト用')}
        {item('backup', 'バックアップと復元', local.lastBackupAt ? `最終書き出し ${fmtYMDLong(new Date(local.lastBackupAt).toISOString().slice(0, 10))}` : '端末内に毎日自動保存')}
        {item('security', 'ロック', local.lock ? '暗証番号を設定済み' : 'なし')}
        <div className="field">
          <span className="fl">表示</span>
          <div className="ctl">
            <Seg
              label="表示"
              value={local.theme}
              onChange={(theme) => setLocal({ theme })}
              options={[
                { value: 'system', label: '自動' },
                { value: 'light', label: 'ライト' },
                { value: 'dark', label: 'ダーク' },
              ]}
            />
          </div>
        </div>
        {item('about', 'データの保存先とセキュリティ', 'このアプリについて')}
      </div>
    </>
  );
}

/* ───────── 同期 ───────── */

function SyncPage({ onBack }: { onBack: () => void }) {
  const local = useLocal();
  const status = sync.useSyncStatus();
  const [user, setUser] = useState<{ email?: string } | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [info, setInfo] = useState('');
  const [mode, setMode] = useState<'create' | 'join'>('create');
  const [url, setUrl] = useState(local.sync?.url || '');
  const [key, setKey] = useState(local.sync?.anonKey || '');
  const [email, setEmail] = useState(local.sync?.email || '');
  const [pw, setPw] = useState('');
  const [code, setCode] = useState('');
  const [invite, setInvite] = useState('');

  useEffect(() => {
    void sync.currentUser().then(setUser);
  }, [local.sync?.url]);

  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setErr('');
    setInfo('');
    try {
      await f();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const joined = !!local.sync?.householdId;
  const hasServer = !!local.sync?.url;

  return (
    <>
      <SheetHead title="夫婦で共有・同期" onBack={onBack} />
      <div className="sheet-body">
        {joined ? (
          <>
            <div className="field">
              <span className="fl">状態</span>
              <span style={{ flex: 1, textAlign: 'right' }}>
                {status.state === 'idle' ? '同期済み' : status.state === 'syncing' ? '同期中' : status.state === 'offline' ? 'オフライン' : status.state === 'error' ? status.message : '停止中'}
              </span>
            </div>
            <div className="field">
              <span className="fl">ログイン</span>
              <span style={{ flex: 1, textAlign: 'right', overflow: 'hidden', textOverflow: 'ellipsis' }}>{user?.email || local.sync?.email || '—'}</span>
            </div>
            {!user && (
              <>
                <label className="field">
                  <span className="fl">パスワード</span>
                  <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" />
                </label>
                <div className="sheet-foot">
                  <button className="btn primary" disabled={busy} onClick={() => run(async () => (await sync.authenticate(email || local.sync!.email!, pw, 'signin'), await sync.startSyncIfConfigured(), setUser(await sync.currentUser())))}>
                    ログイン
                  </button>
                </div>
              </>
            )}
            <div className="sheet-foot">
              <button className="btn quiet" disabled={busy} onClick={() => sync.syncNow()}>
                <Icon name="sync" size={18} />
                今すぐ同期
              </button>
              <button className="btn quiet" disabled={busy} onClick={() => run(async () => setInvite(await sync.inviteCode()))}>
                招待コード
              </button>
            </div>
            {invite && (
              <>
                <div className="code-box">{invite}</div>
                <div className="sheet-foot">
                  <button className="btn quiet" onClick={() => void copy(invite)}>
                    コピー
                  </button>
                  {typeof navigator.share === 'function' && (
                    <button className="btn quiet" onClick={() => void navigator.share({ text: invite }).catch(() => undefined)}>
                      共有
                    </button>
                  )}
                  <button className="btn quiet" onClick={() => run(async () => setInvite(await sync.rotateInvite()))}>
                    作り直す
                  </button>
                </div>
                <p className="form-note">このコードには家計を復号する鍵が含まれます。パートナー以外に渡さないでください。漏れたときは「作り直す」で古いコードを無効にできます(暗号鍵は変わりません)。</p>
              </>
            )}
            <div className="sheet-foot">
              <button className="btn danger" onClick={() => run(async () => (await sync.leaveSync(), setUser(null)))}>
                この端末の同期をやめる
              </button>
            </div>
            <p className="form-note">同期をやめても、この端末のデータは残ります。</p>
          </>
        ) : (
          <>
            <p className="form-note" style={{ paddingTop: 0 }}>
              夫婦それぞれのiPhoneで同じ家計を見られます。データは端末で暗号化してから送るため、サーバーには暗号文しか保存されません。同期しなくても、すべての機能はこの端末だけで使えます。
            </p>
            <div className="seg-wrap" style={{ paddingTop: 12 }}>
              <Seg
                label="始め方"
                value={mode}
                onChange={setMode}
                options={[
                  { value: 'create', label: '家計を作る(1人目)' },
                  { value: 'join', label: '招待で参加(2人目)' },
                ]}
              />
            </div>
            {mode === 'join' && (
              <>
                <label className="field" style={{ alignItems: 'stretch', flexDirection: 'column', gap: 4, paddingTop: 8 }}>
                  <span className="label">パートナーから受け取った招待コード</span>
                  <textarea className="input-box" value={code} onChange={(e) => setCode(e.target.value)} placeholder="KB1. から始まるコード" spellCheck={false} autoCapitalize="off" autoCorrect="off" />
                </label>
              </>
            )}
            {mode === 'create' && (
              <>
                <div className="section-h">サーバー(Supabase)</div>
                <label className="field">
                  <span className="fl">Project URL</span>
                  <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://xxxx.supabase.co" autoCapitalize="off" autoCorrect="off" inputMode="url" />
                </label>
                <label className="field">
                  <span className="fl">anon key</span>
                  <input value={key} onChange={(e) => setKey(e.target.value)} placeholder="公開用のキー" autoCapitalize="off" autoCorrect="off" />
                </label>
                {!hasServer && (
                  <p className="form-note">
                    Supabaseで無料のプロジェクトを作り、SQL Editorでリポジトリの <code>supabase/schema.sql</code> を実行してから、Settings → API の URL と anon key を入れます。
                  </p>
                )}
              </>
            )}
            <div className="section-h">アカウント(各自で登録)</div>
            <label className="field">
              <span className="fl">メール</span>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" autoCapitalize="off" />
            </label>
            <label className="field">
              <span className="fl">パスワード</span>
              <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" placeholder="8文字以上" />
            </label>
            {err && <p className="form-error">{err}</p>}
            {info && <p className="form-note accent-text">{info}</p>}
            <div className="sheet-foot">
              {(['signup', 'signin'] as const).map((m) => (
                <button
                  key={m}
                  className={'btn ' + (m === 'signup' ? 'quiet' : 'primary')}
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      if (mode === 'join') sync.prepareJoin(code);
                      else await sync.saveServer(url, key);
                      const r = await sync.authenticate(email.trim(), pw, m);
                      if (r.needsConfirm) {
                        setInfo('確認メールを送りました。メールのリンクを開いてから「ログインして続ける」を押してください。');
                        return;
                      }
                      if (mode === 'join') {
                        await sync.joinHousehold(code);
                        toast('パートナーの家計に参加しました');
                      } else {
                        setInvite(await sync.createHousehold());
                        toast('家計を作りました。招待コードをパートナーに送ってください');
                      }
                    })
                  }
                >
                  {m === 'signup' ? '新規登録' : 'ログインして続ける'}
                </button>
              ))}
            </div>
            {mode === 'join' && <p className="form-note">参加すると、この端末にある記録はバックアップしたうえでパートナーの家計に置き換わります(設定 → バックアップから戻せます)。</p>}
          </>
        )}
      </div>
    </>
  );
}

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast('コピーしました');
  } catch {
    toast('コピーできませんでした。長押しで選択してください');
  }
}

/* ───────── 家族 ───────── */

function MembersPage({ onBack }: { onBack: () => void }) {
  const d = useData();
  const local = useLocal();
  const [members, setMembers] = useState(d.household.members);
  const [ratio, setRatio] = useState(d.household.defaultSplit[members[0].id] ?? 50);
  const [name, setName] = useState(d.household.name);
  const commit = () => {
    const ch = updateHousehold({ members, name, defaultSplit: { [members[0].id]: ratio, [members[1].id]: 100 - ratio } });
    onBack();
    undoToast('保存しました', () => undo([ch]));
  };
  return (
    <>
      <SheetHead title="家族と負担割合" onBack={onBack} />
      <div className="sheet-body">
        <label className="field">
          <span className="fl">家計の名前</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={20} />
        </label>
        {members.map((m, i) => (
          <label key={m.id} className="field">
            <span className="fl">{i === 0 ? '1人目' : '2人目'}の名前</span>
            <input value={m.name} onChange={(e) => setMembers(members.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} maxLength={12} />
          </label>
        ))}
        <div className="field">
          <span className="fl">この端末の人</span>
          <div className="ctl">
            <Seg
              label="この端末を使う人"
              value={local.me}
              onChange={(me) => {
                setLocal({ me });
                store.me = me;
              }}
              options={members.map((m) => ({ value: m.id, label: m.name.slice(0, 6) }))}
            />
          </div>
        </div>
        <div className="section-h">共通の支出の負担割合(既定)</div>
        <div className="field">
          <span className="fl num">
            {members[0].name.slice(0, 5)} {ratio}%
          </span>
          <input type="range" min={0} max={100} step={5} value={ratio} onChange={(e) => setRatio(Number(e.target.value))} style={{ accentColor: 'var(--accent)' }} aria-label="1人目の負担割合" />
          <span className="suffix num">
            {100 - ratio}% {members[1].name.slice(0, 5)}
          </span>
        </div>
        <p className="form-note">入力のたびに変えることもできます。収入の比率に合わせるなど、話し合って決めた割合を設定してください。</p>
      </div>
      <div className="sheet-foot">
        <button className="btn primary" onClick={commit}>
          保存
        </button>
      </div>
    </>
  );
}

/* ───────── カテゴリー ───────── */

function CategoriesPage({ onBack }: { onBack: () => void }) {
  const d = useData();
  const [cats, setCats] = useState<Category[]>(d.household.categories);
  const [kind, setKind] = useState<'expense' | 'income'>('expense');
  const [newName, setNewName] = useState('');
  const commit = () => {
    const ch = updateHousehold({ categories: cats.map((c) => ({ ...c, name: c.name.trim() || categoryName(d.household, c.id) })) });
    onBack();
    undoToast('カテゴリーを保存しました', () => undo([ch]));
  };
  const list = cats.filter((c) => c.kind === kind);
  return (
    <>
      <SheetHead title="カテゴリー" onBack={onBack} />
      <div className="sheet-body">
        <div className="seg-wrap">
          <Seg
            label="種類"
            value={kind}
            onChange={setKind}
            options={[
              { value: 'expense', label: '支出' },
              { value: 'income', label: '収入' },
            ]}
          />
        </div>
        {list.map((c) => (
          <div key={c.id} className="field">
            <input style={{ textAlign: 'left' }} value={c.name} onChange={(e) => setCats(cats.map((x) => (x.id === c.id ? { ...x, name: e.target.value } : x)))} maxLength={8} aria-label="カテゴリー名" />
            <span className="label">表示</span>
            <Switch on={!c.hidden} label={`${c.name}を表示`} onChange={(v) => setCats(cats.map((x) => (x.id === c.id ? { ...x, hidden: !v } : x)))} />
          </div>
        ))}
        <div className="field">
          <input style={{ textAlign: 'left' }} value={newName} placeholder="新しいカテゴリー" onChange={(e) => setNewName(e.target.value)} maxLength={8} />
          <button
            className="link"
            disabled={!newName.trim()}
            onClick={() => {
              setCats([...cats, { id: 'c_' + uid().slice(0, 8), name: newName.trim(), kind, sort: cats.length + 30 }]);
              setNewName('');
            }}
          >
            追加
          </button>
        </div>
        <p className="form-note">非表示にしても、過去の明細のカテゴリーはそのまま残ります。名前は8文字まで。</p>
      </div>
      <div className="sheet-foot">
        <button className="btn primary" onClick={commit}>
          保存
        </button>
      </div>
    </>
  );
}

/* ───────── CSV ───────── */

function download(name: string, text: string, type: string) {
  const blob = new Blob([text], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function ImportPage({ onBack }: { onBack: () => void }) {
  const d = useData();
  const { me } = useLocal();
  const { close } = useSheet();
  const partner = partnerOf(d.household, me);
  const [source, setSource] = useState<'bank' | 'card'>('card');
  const [rows, setRows] = useState<(ImportRow & { use: boolean })[] | null>(null);
  const [err, setErr] = useState('');
  const [target, setTarget] = useState('');
  const [scope, setScope] = useState<'shared' | 'me' | 'partner'>('shared');
  const targets = source === 'card' ? d.card.filter((c) => !c.archived) : d.account.filter((a) => a.type === 'bank' && !a.archived);

  const onFile = async (file?: File) => {
    if (!file) return;
    setErr('');
    try {
      const text = decodeBytes(await file.arrayBuffer());
      const table = parseCSV(text);
      const g = guessColumns(table);
      if (!g) throw new Error('日付と金額の列が見つかりません。見出し行(日付・金額・内容など)のあるCSVを選んでください');
      const r = toImportRows(table, g, d.household, d.tx, source);
      if (!r.length) throw new Error('取り込める行がありませんでした');
      setRows(r.map((x) => ({ ...x, use: !x.duplicate })));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const commit = () => {
    if (!rows) return;
    const pick = rows.filter((r) => r.use);
    const owner = scope === 'partner' ? partner : me;
    const items = pick.map((r) => ({
      col: 'tx' as const,
      rec: {
        id: uid(),
        kind: r.kind,
        date: r.date,
        amount: r.amount,
        category: r.category,
        memo: r.memo || undefined,
        scope: scope === 'shared' ? ('shared' as const) : ('personal' as const),
        owner,
        paidBy: owner,
        method: source === 'card' ? ('card' as const) : ('bank' as const),
        cardId: source === 'card' ? target || undefined : undefined,
        accountId: source === 'bank' && r.kind !== 'transfer' ? target || undefined : undefined,
        fromAccountId: source === 'bank' && r.kind === 'transfer' ? target || undefined : undefined,
        importKey: r.importKey,
      },
    }));
    const ch = store.putMany(items as never);
    close();
    undoToast(`${items.length}件を取り込みました`, () => undo(ch));
  };

  const exportCsv = () => {
    const name = (list: { id: string; name: string }[]) => (id?: string) => list.find((x) => x.id === id)?.name || '';
    const csv = exportTx(d.tx, d.household, { account: name(d.account), card: name(d.card) });
    download(`kakeibo-${today()}.csv`, csv, 'text/csv;charset=utf-8');
  };

  return (
    <>
      <SheetHead title="CSVの取り込み・書き出し" onBack={onBack} />
      <div className="sheet-body">
        {!rows ? (
          <>
            <div className="section-h">書き出し</div>
            <button className="row tap" onClick={exportCsv}>
              <div className="main">
                <div className="t">すべての明細をCSVで保存</div>
                <div className="s">{d.tx.length}件 · Excel・Numbersで開けます(UTF-8)</div>
              </div>
              <Icon name="file" size={20} />
            </button>
            <div className="section-h">取り込み</div>
            <div className="seg-wrap">
              <Seg
                label="明細の種類"
                value={source}
                onChange={(v) => {
                  setSource(v);
                  setTarget('');
                }}
                options={[
                  { value: 'card', label: 'カードの明細' },
                  { value: 'bank', label: '銀行の明細' },
                ]}
              />
            </div>
            <label className="field">
              <span className="fl">{source === 'card' ? 'カード' : '口座'}</span>
              <select value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="">指定しない</option>
                {targets.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="fl">区分</span>
              <select value={scope} onChange={(e) => setScope(e.target.value as typeof scope)}>
                <option value="shared">共通</option>
                <option value="me">自分の個人支出</option>
                <option value="partner">パートナーの個人支出</option>
              </select>
            </label>
            <div className="sheet-foot">
              <label className="btn primary" style={{ flex: 1 }}>
                CSVファイルを選ぶ
                <input type="file" accept=".csv,text/csv,text/plain" hidden onChange={(e) => void onFile(e.target.files?.[0])} />
              </label>
            </div>
            {err && <p className="form-error">{err}</p>}
            <p className="form-note">日付・金額・内容の列を自動で見つけます(Shift_JISにも対応)。銀行の明細では、カード会社への引き落としを「振替」として取り込み、カードの支出と二重に数えないようにします。すでに登録済みと思われる行は最初から外してあります。</p>
          </>
        ) : (
          <>
            <p className="form-note" style={{ paddingTop: 0 }}>
              {rows.filter((r) => r.use).length}件を取り込みます(全{rows.length}件、重複の可能性 {rows.filter((r) => r.duplicate).length}件)。
            </p>
            {rows.map((r, i) => (
              <div key={r.importKey + i} className="row two">
                <div className="main">
                  <div className="t">{r.memo || '(内容なし)'}</div>
                  <div className="s">
                    {r.date.slice(5).replace('-', '/')} · {r.kind === 'transfer' ? '振替(カード引落など)' : categoryName(d.household, r.category)}
                    {r.kind === 'income' ? ' · 収入' : ''}
                    {r.duplicate ? ' · 重複の可能性' : ''}
                  </div>
                </div>
                <span className="v num">{yen(r.amount)}</span>
                <Switch on={r.use} label="取り込む" onChange={(v) => setRows(rows.map((x, j) => (j === i ? { ...x, use: v } : x)))} />
              </div>
            ))}
          </>
        )}
      </div>
      {rows && (
        <div className="sheet-foot">
          <button className="btn quiet" style={{ flex: 'none' }} onClick={() => setRows(null)}>
            やめる
          </button>
          <button className="btn primary" onClick={commit} disabled={!rows.some((r) => r.use)}>
            取り込む
          </button>
        </div>
      )}
    </>
  );
}

/* ───────── バックアップ ───────── */

function BackupPage({ onBack }: { onBack: () => void }) {
  const [list, setList] = useState<BackupEntry[]>([]);
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [pending, setPending] = useState<unknown>(null);
  const [armed, setArmed] = useState('');
  useEffect(() => {
    void listBackups().then(setList);
  }, []);
  const total = useMemo(() => store.allRaw().filter((r) => !r.rec.deleted).length, []);

  const exportFile = async () => {
    const json = JSON.stringify(exportBackup());
    const text = pw ? await encryptWithPassword(pw, json) : json;
    download(`kakeibo-backup-${today()}${pw ? '-locked' : ''}.json`, text, 'application/json');
    setLocal({ lastBackupAt: Date.now() });
  };

  const onFile = async (file?: File) => {
    if (!file) return;
    setErr('');
    try {
      const parsed = JSON.parse(await file.text());
      if (parsed.enc) {
        setPending(parsed);
        return;
      }
      if (!isBackup(parsed)) throw new Error('カケイボくんのバックアップではありません');
      await doRestore(parsed);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '読み込めませんでした');
    }
  };
  const doRestore = async (b: unknown) => {
    if (!isBackup(b)) throw new Error('カケイボくんのバックアップではありません');
    await restoreBackup(b);
    toast(`復元しました(${b.records.length}件)。復元前の状態は端末内に保存しています`);
    setList(await listBackups());
  };

  return (
    <>
      <SheetHead title="バックアップと復元" onBack={onBack} />
      <div className="sheet-body">
        <div className="section-h">ファイルに保存</div>
        <label className="field">
          <span className="fl">パスワード</span>
          <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="任意(付けると暗号化)" autoComplete="new-password" />
        </label>
        <div className="sheet-foot">
          <button className="btn primary" onClick={() => void exportFile()}>
            バックアップを保存({total}件)
          </button>
        </div>
        <p className="form-note">iPhoneでは「ファイル」アプリやiCloud Driveに保存できます。ブラウザのデータを消すと端末内の記録も消えるため、定期的に保存してください。</p>
        <div className="section-h">ファイルから復元</div>
        {pending ? (
          <>
            <label className="field">
              <span className="fl">パスワード</span>
              <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" />
            </label>
            <div className="sheet-foot">
              <button
                className="btn primary"
                onClick={() =>
                  void (async () => {
                    try {
                      const text = await decryptWithPassword(pw, pending as { salt: string; iv: string; ct: string });
                      await doRestore(JSON.parse(text));
                      setPending(null);
                    } catch {
                      setErr('パスワードが違うか、ファイルが壊れています');
                    }
                  })()
                }
              >
                復号して復元
              </button>
            </div>
          </>
        ) : (
          <div className="sheet-foot">
            <label className="btn quiet" style={{ flex: 1 }}>
              ファイルを選ぶ
              <input type="file" accept=".json,application/json" hidden onChange={(e) => void onFile(e.target.files?.[0])} />
            </label>
          </div>
        )}
        {err && <p className="form-error">{err}</p>}
        <p className="form-note">復元すると今のデータは置き換わります(復元前の状態は自動で端末内に保存します)。同期中なら、パートナーの端末にも反映されます。</p>
        <div className="section-h">端末内の自動バックアップ</div>
        {list.length === 0 && <p className="form-note">まだありません(記録がある日に1日1回作ります)</p>}
        {list.map((b) => (
          <div key={b.id} className="row">
            <div className="main">
              <div className="t">{b.id.startsWith('before-') ? (b.id === 'before-join' ? '参加前の状態' : '復元前の状態') : fmtYMDLong(b.id)}</div>
              <div className="s">
                {new Date(b.at).toLocaleString('ja-JP')} · {b.count}件
              </div>
            </div>
            <button
              className={'link' + (armed === b.id ? ' danger-text' : '')}
              onClick={() => {
                // 誤タップで今のデータを置き換えないよう、2回押しで実行する
                if (armed !== b.id) return setArmed(b.id);
                setArmed('');
                void (async () => {
                  try {
                    await doRestore(JSON.parse(b.json));
                  } catch (e) {
                    setErr(e instanceof Error ? e.message : '復元できませんでした');
                  }
                })();
              }}
            >
              {armed === b.id ? 'もう一度押すと復元' : '復元'}
            </button>
          </div>
        ))}
      </div>
    </>
  );
}

/* ───────── ロック ───────── */

function SecurityPage({ onBack }: { onBack: () => void }) {
  const local = useLocal();
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [err, setErr] = useState('');
  const commit = async () => {
    if (!/^\d{4,6}$/.test(pin)) return setErr('4〜6桁の数字にしてください');
    if (pin !== pin2) return setErr('確認用の番号が一致しません');
    const salt = randomBytes(16);
    const iterations = 200_000;
    const hash = await hashSecret(pin, salt, iterations);
    setLocal({ lock: { hash, salt: b64(salt), iterations, length: pin.length } });
    setPin('');
    setPin2('');
    toast('ロックを設定しました。次に開いたときから有効です');
  };
  return (
    <>
      <SheetHead title="ロック" onBack={onBack} />
      <div className="sheet-body">
        {local.lock ? (
          <>
            <p className="form-note" style={{ paddingTop: 0 }}>
              起動時と、5分以上ほかのアプリを使った後に暗証番号を求めます。
            </p>
            <div className="sheet-foot">
              <button className="btn danger" onClick={() => setLocal({ lock: undefined })}>
                ロックを解除する
              </button>
            </div>
          </>
        ) : (
          <>
            <label className="field">
              <span className="fl">暗証番号</span>
              <input type="password" inputMode="numeric" autoComplete="new-password" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="4〜6桁" />
            </label>
            <label className="field">
              <span className="fl">もう一度</span>
              <input type="password" inputMode="numeric" autoComplete="new-password" value={pin2} onChange={(e) => setPin2(e.target.value.replace(/\D/g, '').slice(0, 6))} />
            </label>
            {err && <p className="form-error">{err}</p>}
            <div className="sheet-foot">
              <button className="btn primary" onClick={() => void commit()}>
                ロックを設定
              </button>
            </div>
          </>
        )}
        <p className="form-note">ロックは画面をのぞき見から守るためのものです。端末内のデータそのものは暗号化されないため、iPhone本体のパスコードも必ず設定してください。番号を忘れたときは、ブラウザのサイトデータを消すと解除できます(記録も消えるので、先にバックアップを)。</p>
      </div>
    </>
  );
}

/* ───────── このアプリについて ───────── */

function AboutPage({ onBack }: { onBack: () => void }) {
  const [persisted, setPersisted] = useState<boolean | null>(null);
  useEffect(() => {
    void navigator.storage?.persisted?.().then(setPersisted);
  }, []);
  return (
    <>
      <SheetHead title="データとセキュリティ" onBack={onBack} />
      <div className="sheet-body">
        <div className="form-note" style={{ display: 'grid', gap: 12, paddingTop: 0 }}>
          <p>
            <b style={{ color: 'var(--text)' }}>保存先:</b> 記録はこの端末のブラウザ(IndexedDB)に保存します。広告や解析のための送信は一切ありません。
          </p>
          <p>
            <b style={{ color: 'var(--text)' }}>同期:</b> 夫婦の同期を設定したときだけ、端末でAES-256-GCMで暗号化した記録をSupabaseに送ります。暗号鍵は招待コードで夫婦の端末にだけ渡り、サーバーには送りません。「非公開」にした明細は送りません。
          </p>
          <p>
            <b style={{ color: 'var(--text)' }}>レシート:</b> 画像は端末の中だけで読み取り、外部に送りません。
          </p>
          <p>
            <b style={{ color: 'var(--text)' }}>保存の保護:</b> {persisted === null ? '確認中' : persisted ? 'ブラウザに自動削除しないよう設定済みです。' : 'ブラウザが容量不足のときに消す可能性があります。ホーム画面に追加すると保護されやすくなります。'}
          </p>
          <p>
            <b style={{ color: 'var(--text)' }}>計算の扱い:</b> カードの請求額・口座残高は記録からの推定、将来予測は概算です。金融機関の公式な金額ではありません。
          </p>
          <p className="min">カケイボくん v1.0</p>
        </div>
      </div>
    </>
  );
}


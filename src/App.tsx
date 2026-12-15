import { useEffect, useRef, useState } from 'react';
import { useLocal } from './store/app';
import { Icon } from './ui/icons';
import { sheet, SheetHost, ToastHost } from './ui/kit';
import { go, useNav, type Tab } from './ui/nav';
import { Assets } from './screens/Assets';
import { EntrySheet } from './screens/EntrySheet';
import { Future } from './screens/Future';
import { Home } from './screens/Home';
import { Ledger } from './screens/Ledger';
import { LockScreen } from './screens/Lock';

const TABS: { id: Tab | 'add'; label: string; icon: 'home' | 'list' | 'plus' | 'layers' | 'trend' }[] = [
  { id: 'home', label: 'ホーム', icon: 'home' },
  { id: 'ledger', label: '収支', icon: 'list' },
  { id: 'add', label: '入力', icon: 'plus' },
  { id: 'assets', label: '資産', icon: 'layers' },
  { id: 'future', label: '将来', icon: 'trend' },
];

const LOCK_AFTER = 5 * 60 * 1000;

export function App() {
  const { tab } = useNav();
  const local = useLocal();
  const appRef = useRef<HTMLDivElement>(null);
  const [locked, setLocked] = useState(!!local.lock);

  // 背景に回って5分たったらロック
  useEffect(() => {
    if (!local.lock) return;
    let hiddenAt = 0;
    const f = () => {
      if (document.visibilityState === 'hidden') hiddenAt = Date.now();
      else if (hiddenAt && Date.now() - hiddenAt > LOCK_AFTER) setLocked(true);
    };
    document.addEventListener('visibilitychange', f);
    return () => document.removeEventListener('visibilitychange', f);
  }, [local.lock]);

  useEffect(() => {
    const root = document.documentElement;
    if (local.theme === 'system') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', local.theme);
    const dark = local.theme === 'dark' || (local.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#161917' : '#F1EEE7');
  }, [local.theme]);

  return (
    <SheetHost appRef={appRef}>
      <div className="app" ref={appRef}>
        <main style={{ minHeight: 0, display: 'grid' }}>
          {tab === 'home' && <Home />}
          {tab === 'ledger' && <Ledger />}
          {tab === 'assets' && <Assets />}
          {tab === 'future' && <Future />}
        </main>
        <nav className="tabbar" aria-label="画面の切り替え">
          {TABS.map((t) =>
            t.id === 'add' ? (
              <button key="add" id="tab-add" className="tab-add" aria-label="支出・収入を入力" onClick={() => sheet.open(<EntrySheet />, { label: '入力' })}>
                <span>
                  <Icon name="plus" />
                </span>
              </button>
            ) : (
              <button key={t.id} id={'tab-' + t.id} className="tab" aria-current={tab === t.id ? 'page' : undefined} onClick={() => go({ tab: t.id as Tab })}>
                <Icon name={t.icon} size={24} />
                {t.label}
              </button>
            ),
          )}
        </nav>
      </div>
      <ToastHost />
      {locked && local.lock && <LockScreen onUnlock={() => setLocked(false)} />}
    </SheetHost>
  );
}

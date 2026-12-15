import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { boot, runRecurring } from './store/app';
import { startSyncIfConfigured } from './sync/manager';
import { toast, watchViewport } from './ui/kit';
import './styles/app.css';
import './styles/screens.css';

async function main() {
  watchViewport();
  const root = createRoot(document.getElementById('root')!);
  try {
    await boot();
  } catch (e) {
    document.getElementById('root')!.innerHTML =
      '<div style="padding:24px;font:15px/1.5 -apple-system,sans-serif">データを読み込めませんでした。プライベートブラウズでは保存できない場合があります。<br><small>' +
      String(e instanceof Error ? e.message : e).replace(/[<>&]/g, '') +
      '</small></div>';
    return;
  }
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  void startSyncIfConfigured();
  // 日付が変わったら定期の明細を作る
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') runRecurring();
  });
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    const { registerSW } = await import('virtual:pwa-register');
    registerSW({
      immediate: true,
      onNeedRefresh() {
        toast('新しいバージョンがあります', { action: { label: '更新', run: () => location.reload() }, ms: 10000 });
      },
    });
  }
}

void main();

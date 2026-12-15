import { useSyncStatus, syncNow } from '../sync/manager';
import { sheet } from '../ui/kit';
import { SettingsSheet } from './Settings';

/** 上部の小さな同期状態。端末内保存だけのときは何も出さない */
export function SyncPill() {
  const s = useSyncStatus();
  if (s.state === 'off') return null;
  const open = () => sheet.open(<SettingsSheet page="sync" />, { label: '設定', tall: true });
  if (s.state === 'syncing')
    return (
      <span className="sync-pill busy" role="status">
        <i />
        同期中
      </span>
    );
  if (s.state === 'error')
    return (
      <button className="sync-pill err" onClick={open} aria-label={`同期できません: ${s.message}`}>
        <i />
        {s.pending ? `未送信 ${s.pending}件` : '同期エラー'}
      </button>
    );
  if (s.state === 'offline')
    return (
      <button className="sync-pill err" onClick={syncNow}>
        <i />
        オフライン{s.pending ? ` · 未送信 ${s.pending}件` : ''}
      </button>
    );
  return (
    <button className="sync-pill" onClick={syncNow} aria-label="同期済み。押すと今すぐ同期">
      <i />
      同期済み
    </button>
  );
}

'use client';

import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import Dialog from '@/components/ui/Dialog';
import Button from '@/components/ui/Button';
import { useLocale } from '@/i18n/context';
import type { SyncStatus } from '@/hooks/useAppData';

const INPUT_CLASS = [
  'w-full px-4 py-3 rounded-[var(--radius)]',
  'bg-[var(--surface-btn)] border-none',
  'text-[var(--foreground)] text-[var(--fs-item)]',
  'focus:outline-none focus:shadow-[inset_0_0_0_1.5px_var(--foreground)]',
  'transition-all',
].join(' ');

interface SyncModalProps {
  open: boolean;
  onClose: () => void;
  enabled: boolean;
  status: SyncStatus;
  lastSyncedAt: number | null;
  onConnect: (key: string) => Promise<boolean>;
  onSyncNow: () => void;
  onDisconnect: () => void;
}

export default function SyncModal({
  open,
  onClose,
  enabled,
  status,
  lastSyncedAt,
  onConnect,
  onSyncNow,
  onDisconnect,
}: SyncModalProps) {
  const { t, locale } = useLocale();
  const [key, setKey] = useState('');
  const [connecting, setConnecting] = useState(false);

  const handleConnect = async () => {
    if (!key.trim() || connecting) return;
    setConnecting(true);
    const ok = await onConnect(key);
    setConnecting(false);
    if (ok) setKey('');
  };

  const statusText: Record<SyncStatus, string> = {
    off: '',
    syncing: t.syncStatusSyncing,
    synced: t.syncStatusSynced,
    error: t.syncStatusError,
    auth_error: t.syncStatusAuthError,
  };
  const statusColor =
    status === 'synced'
      ? 'text-[var(--g-success)]'
      : status === 'error' || status === 'auth_error'
        ? 'text-[var(--g-error)]'
        : 'text-[var(--muted-foreground)]';

  const lastText = lastSyncedAt
    ? new Date(lastSyncedAt).toLocaleString(locale === 'ko' ? 'ko-KR' : 'en-US', {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : null;

  return (
    <Dialog open={open} onClose={onClose} title={t.syncTitle} width="sm">
      <div className="flex flex-col gap-4">
        <p className="text-[var(--fs-item)] leading-relaxed text-[var(--muted-foreground)]">{t.syncDesc}</p>

        {enabled ? (
          <>
            <div className="flex flex-col gap-1">
              <p className={`text-[var(--fs-item)] font-semibold ${statusColor}`}>{statusText[status]}</p>
              {lastText && (
                <p className="text-[14px] text-[var(--muted-foreground)]">
                  {t.syncLastSynced} · {lastText}
                </p>
              )}
            </div>
            <div className="flex gap-2">
              <Button variant="ghost" className="flex-1" onClick={onDisconnect}>
                {t.syncDisconnect}
              </Button>
              <Button className="flex-1" onClick={onSyncNow} disabled={status === 'syncing'}>
                <RefreshCw size={14} className={status === 'syncing' ? 'animate-spin' : ''} />
                {t.syncNow}
              </Button>
            </div>
          </>
        ) : (
          <>
            <input
              type="password"
              autoComplete="off"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void handleConnect(); }}
              placeholder={t.syncKeyPlaceholder}
              className={INPUT_CLASS}
            />
            {(status === 'auth_error' || status === 'error') && (
              <p className={`text-[14px] ${statusColor}`}>{statusText[status]}</p>
            )}
            <p className="text-[14px] leading-snug text-[var(--muted-foreground)]">{t.syncFirstConnectNote}</p>
            <Button onClick={() => void handleConnect()} disabled={!key.trim() || connecting}>
              {t.syncConnect}
            </Button>
          </>
        )}
      </div>
    </Dialog>
  );
}

import React from 'react';
import { BellRing, CheckCircle2 } from 'lucide-react';

export interface IncomingAdminMessage {
  id: string;
  text: string;
  createdAt: number;
}

interface AdminMessagePopupProps {
  queue: IncomingAdminMessage[];
  onAcknowledge: (messageId: string) => void;
}

export const AdminMessagePopup: React.FC<AdminMessagePopupProps> = ({
  queue,
  onAcknowledge,
}) => {
  if (queue.length === 0) return null;

  const current = queue[0];
  const pendingCount = queue.length;
  const formattedTime = new Date(current.createdAt).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  return (
    <div
      role="alertdialog"
      aria-live="assertive"
      aria-label="New message from admin"
      className="fixed right-4 top-4 z-50 w-[min(24rem,calc(100vw-2rem))] rounded-xl border-2 border-amber-400/70 bg-slate-900/95 p-4 shadow-2xl shadow-black/60 backdrop-blur"
    >
      <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
        <div className="flex items-center gap-2 text-amber-300">
          <BellRing className="h-4 w-4 animate-pulse" />
          <span className="text-xs font-bold uppercase tracking-wider">
            New Message From Admin
          </span>
        </div>
        {pendingCount > 1 && (
          <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-[11px] font-semibold text-amber-200 border border-amber-400/40">
            {pendingCount} pending
          </span>
        )}
      </div>

      {/* Rendered strictly as plain text (React text node) — never HTML */}
      <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-100">
        {current.text}
      </p>

      <div className="mt-4 flex items-center justify-between gap-3 pt-1">
        <span className="text-[11px] text-slate-400">Sent at {formattedTime}</span>
        <button
          type="button"
          onClick={() => onAcknowledge(current.id)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-3.5 py-2 text-xs font-bold uppercase tracking-wide text-slate-950 hover:bg-amber-300 focus:outline-none focus:ring-2 focus:ring-amber-300 transition"
        >
          <CheckCircle2 className="h-4 w-4" />
          Got it / Acknowledge
        </button>
      </div>
    </div>
  );
};

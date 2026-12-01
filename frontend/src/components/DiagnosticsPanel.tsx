import React, { useState } from 'react';
import { Check, Copy, RefreshCw, AlertTriangle } from 'lucide-react';
import {
  DiagnosticsState,
  formatDiagnosticSummary,
} from '../services/diagnostics';

interface DiagnosticsPanelProps {
  diagnostics: DiagnosticsState;
  role: 'sender' | 'receiver';
  onRetest?: () => void;
}

function getBadgeClasses(value: string): string {
  if (
    value === 'PASS' ||
    value === 'CONNECTED' ||
    value === 'GRANTED' ||
    value === 'ONLINE' ||
    value === 'RECEIVING'
  ) {
    return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
  }
  if (value === 'DENIED' || value === 'FAIL' || value === 'FAILED') {
    return 'bg-rose-500/15 text-rose-300 border-rose-500/30';
  }
  return 'bg-slate-700/50 text-slate-300 border-slate-600/50';
}

export const DiagnosticsPanel: React.FC<DiagnosticsPanelProps> = ({
  diagnostics,
  role,
  onRetest,
}) => {
  const [copied, setCopied] = useState(false);
  const { badges, reportText } = formatDiagnosticSummary(diagnostics, role);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(reportText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback
    }
  };

  const detailedItems: Array<{ label: string; value: string }> = [
    { label: '1. GitHub Pages / Website accessibility', value: diagnostics.websiteAccessible },
    { label: '2. Local network permission', value: diagnostics.localNetworkPermission },
    { label: '3. Laptop backend reachability', value: diagnostics.backendReachable },
    { label: '4. WebSocket connectivity', value: diagnostics.websocketConnected },
    { label: '5. Sender registration', value: diagnostics.senderRegistered },
    { label: '6. Receiver authentication', value: diagnostics.receiverAuthenticated },
    { label: '7. SDP exchange', value: diagnostics.sdpExchanged },
    { label: '8. ICE exchange', value: diagnostics.iceExchanged },
    { label: '9. WebRTC connectivity', value: diagnostics.webrtcConnected },
    { label: '10. Video reception', value: diagnostics.videoReceiving },
  ];

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-200">
            Network &amp; Connection Diagnostics
          </h2>
          <p className="text-xs text-slate-400">
            Target backend: <code className="text-slate-300">{diagnostics.targetEndpoint || 'Not loaded'}</code>
          </p>
        </div>
        <div className="flex items-center gap-2">
          {onRetest && (
            <button
              type="button"
              onClick={onRetest}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 transition"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Re-test Backend
            </button>
          )}
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 transition"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? 'Copied!' : 'Copy Diagnostic Report'}
          </button>
        </div>
      </div>

      {diagnostics.lastError && (
        <div className="mt-3 flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <span>{diagnostics.lastError}</span>
        </div>
      )}

      <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {Object.entries(badges).map(([key, value]) => (
          <div
            key={key}
            className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5"
          >
            <div className="text-[11px] text-slate-400">{key}</div>
            <div className="mt-1">
              <span
                className={`inline-block rounded border px-2 py-0.5 text-xs font-semibold ${getBadgeClasses(value)}`}
              >
                {value}
              </span>
            </div>
          </div>
        ))}
      </div>

      <details className="mt-4">
        <summary className="cursor-pointer text-xs font-medium text-slate-400 hover:text-slate-200">
          View all 10 diagnostic checks
        </summary>
        <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
          {detailedItems.map((item) => (
            <div
              key={item.label}
              className="flex items-center justify-between rounded border border-slate-800/80 bg-slate-950/40 px-3 py-1.5 text-xs"
            >
              <span className="text-slate-300">{item.label}</span>
              <span className={`rounded border px-1.5 py-0.5 font-mono text-[11px] ${getBadgeClasses(item.value)}`}>
                {item.value}
              </span>
            </div>
          ))}
        </div>
      </details>
    </section>
  );
};

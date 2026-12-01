import React, { useState } from 'react';
import { Send, Check, CheckCheck, Clock, AlertCircle } from 'lucide-react';

export type AdminMessageDeliveryStatus =
  | 'sending'
  | 'delivered'
  | 'acknowledged'
  | 'failed';

export interface SentAdminMessage {
  id: string;
  clientTempId?: string;
  text: string;
  createdAt: number;
  status: AdminMessageDeliveryStatus;
  error?: string;
}

interface MessageComposerProps {
  senderOnline: boolean;
  messages: SentAdminMessage[];
  onSendMessage: (text: string) => void;
}

const MAX_LENGTH = 500;

function StatusBadge({ status }: { status: AdminMessageDeliveryStatus }) {
  switch (status) {
    case 'sending':
      return (
        <span className="inline-flex items-center gap-1 text-xs text-slate-400">
          <Clock className="h-3.5 w-3.5" />
          Sending
        </span>
      );
    case 'delivered':
      return (
        <span className="inline-flex items-center gap-1 text-xs text-sky-300">
          <Check className="h-3.5 w-3.5" />
          Delivered
        </span>
      );
    case 'acknowledged':
      return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-400">
          <CheckCheck className="h-3.5 w-3.5" />
          Acknowledged
        </span>
      );
    case 'failed':
      return (
        <span className="inline-flex items-center gap-1 text-xs text-rose-400">
          <AlertCircle className="h-3.5 w-3.5" />
          Failed
        </span>
      );
  }
}

export const MessageComposer: React.FC<MessageComposerProps> = ({
  senderOnline,
  messages,
  onSendMessage,
}) => {
  const [draft, setDraft] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || trimmed.length > MAX_LENGTH || !senderOnline) return;
    onSendMessage(trimmed);
    setDraft('');
  };

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/80 p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-100">
          Live Message to Sender
        </h2>
        <span className="text-xs text-slate-400">
          {senderOnline ? 'Sender connected' : 'Waiting for sender'}
        </span>
      </div>

      <form onSubmit={handleSubmit} className="mt-3 space-y-2.5">
        <div>
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value.slice(0, MAX_LENGTH))}
            rows={2}
            maxLength={MAX_LENGTH}
            disabled={!senderOnline}
            placeholder={
              senderOnline
                ? 'Type an instruction for the sender (e.g. "Please open the next tab.")...'
                : 'Sender must be connected to send a message.'
            }
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none disabled:opacity-50"
          />
          <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400">
            <span>Popup stays on sender&apos;s screen until they click Acknowledge.</span>
            <span>
              {draft.length}/{MAX_LENGTH}
            </span>
          </div>
        </div>

        <button
          type="submit"
          disabled={!senderOnline || !draft.trim()}
          className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-sky-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-40 transition"
        >
          <Send className="h-4 w-4" />
          Send Message
        </button>
      </form>

      {messages.length > 0 && (
        <div className="mt-4 space-y-2 border-t border-slate-800 pt-3">
          <div className="text-xs font-medium uppercase tracking-wider text-slate-400">
            Session Message Status
          </div>
          <div className="max-h-48 space-y-2 overflow-y-auto pr-1">
            {messages.map((m) => (
              <div
                key={m.id}
                className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="whitespace-pre-wrap break-words text-slate-200">
                    {m.text}
                  </p>
                  <div className="shrink-0">
                    <StatusBadge status={m.status} />
                  </div>
                </div>
                {m.error && (
                  <p className="mt-1 text-[11px] text-rose-400">{m.error}</p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Lock,
  Maximize2,
  Power,
  Wifi,
  WifiOff,
  Monitor,
  AlertCircle,
} from 'lucide-react';
import { AppConfig, loadAppConfig, wsUrlToHttpBase } from '../config/appConfig';
import {
  checkBackendReachability,
  getAddressSpaceForUrl,
} from '../services/localNetworkAccess';
import { SignallingClient, SignalMessage } from '../services/websocket';
import { fetchIceServers, WebRTCManager } from '../services/webrtc';
import {
  createInitialDiagnostics,
  DiagnosticsState,
} from '../services/diagnostics';
import { DiagnosticsPanel } from '../components/DiagnosticsPanel';
import {
  MessageComposer,
  SentAdminMessage,
} from '../components/MessageComposer';

const TOKEN_STORAGE_KEY = 'lss_admin_token';

export const AdminPage: React.FC = () => {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [token, setToken] = useState<string | null>(() =>
    typeof sessionStorage !== 'undefined'
      ? sessionStorage.getItem(TOKEN_STORAGE_KEY)
      : null
  );
  const [requirePassword, setRequirePassword] = useState(false);
  const [backendReady, setBackendReady] = useState(false);
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);

  const [wsConnected, setWsConnected] = useState(false);
  const [senderOnline, setSenderOnline] = useState(false);
  const [senderSharing, setSenderSharing] = useState(false);
  const [receivingVideo, setReceivingVideo] = useState(false);
  const [needsTapToPlay, setNeedsTapToPlay] = useState(false);
  const [sentMessages, setSentMessages] = useState<SentAdminMessage[]>([]);
  const [diagnostics, setDiagnostics] = useState<DiagnosticsState>(() =>
    createInitialDiagnostics()
  );

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const videoContainerRef = useRef<HTMLDivElement | null>(null);
  const signallingRef = useRef<SignallingClient | null>(null);
  const webrtcRef = useRef<WebRTCManager | null>(null);
  const iceServersRef = useRef<RTCIceServer[] | undefined>(undefined);

  const clearVideoStream = useCallback(() => {
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    webrtcRef.current?.close();
    setReceivingVideo(false);
    setNeedsTapToPlay(false);
    setDiagnostics((prev) => ({
      ...prev,
      webrtcConnected: 'PENDING',
      videoReceiving: 'PENDING',
      sdpExchanged: 'PENDING',
      iceExchanged: 'PENDING',
    }));
  }, []);

  const handleSignallingMessage = useCallback(
    async (msg: SignalMessage) => {
      switch (msg.type) {
        case 'joined': {
          setSenderOnline(Boolean(msg.senderOnline));
          setSenderSharing(Boolean(msg.senderSharing));
          setDiagnostics((prev) => ({
            ...prev,
            receiverAuthenticated: 'PASS',
            senderRegistered: msg.senderOnline ? 'PASS' : 'PENDING',
          }));
          break;
        }

        case 'status': {
          const sxOnline = Boolean(msg.senderOnline);
          const sxSharing = Boolean(msg.senderSharing);
          setSenderOnline(sxOnline);
          setSenderSharing(sxSharing);
          setDiagnostics((prev) => ({
            ...prev,
            senderRegistered: sxOnline ? 'PASS' : 'PENDING',
          }));
          if (!sxOnline || !sxSharing) {
            clearVideoStream();
            if (!sxOnline) {
              setSentMessages([]);
            }
          }
          break;
        }

        case 'peer-ready': {
          setSenderOnline(true);
          setDiagnostics((prev) => ({
            ...prev,
            senderRegistered: 'PASS',
          }));
          break;
        }

        case 'offer': {
          if (!msg.sdp) break;
          const webrtc = new WebRTCManager({
            onIceCandidate: (candidate) => {
              signallingRef.current?.send({
                type: 'ice-candidate',
                candidate,
              });
            },
            onTrack: (stream) => {
              if (videoRef.current) {
                videoRef.current.srcObject = stream;
                void videoRef.current
                  .play()
                  .then(() => setNeedsTapToPlay(false))
                  .catch(() => setNeedsTapToPlay(true));
              }
              setReceivingVideo(true);
              setDiagnostics((prev) => ({
                ...prev,
                videoReceiving: 'PASS',
              }));
            },
            onConnectionStateChange: (state) => {
              if (state === 'connected') {
                setDiagnostics((prev) => ({
                  ...prev,
                  webrtcConnected: 'PASS',
                }));
              } else if (state === 'failed' || state === 'disconnected') {
                setDiagnostics((prev) => ({
                  ...prev,
                  webrtcConnected: 'FAIL',
                  videoReceiving: 'FAIL',
                  lastError:
                    state === 'failed'
                      ? 'WebRTC peer-to-peer connection failed (likely strict NAT / 4G-5G mobile carrier NAT). Try Wi-Fi or configure an authorized TURN relay in .env.'
                      : prev.lastError,
                }));
                setReceivingVideo(false);
              }
            },
          }, iceServersRef.current);
          webrtcRef.current = webrtc;

          const answer = await webrtc.handleOfferAndCreateAnswer(
            msg.sdp as RTCSessionDescriptionInit
          );
          signallingRef.current?.send({
            type: 'answer',
            sdp: answer,
          });
          setDiagnostics((prev) => ({
            ...prev,
            sdpExchanged: 'PASS',
          }));
          break;
        }

        case 'ice-candidate': {
          if (msg.candidate) {
            await webrtcRef.current?.addIceCandidate(
              msg.candidate as RTCIceCandidateInit
            );
            setDiagnostics((prev) => ({
              ...prev,
              iceExchanged: 'PASS',
            }));
          }
          break;
        }

        case 'peer-disconnected': {
          if (msg.role === 'sender') {
            setSenderOnline(false);
            setSenderSharing(false);
            clearVideoStream();
            setSentMessages([]);
            setDiagnostics((prev) => ({
              ...prev,
              senderRegistered: 'PENDING',
            }));
          }
          break;
        }

        case 'message-status': {
          const id = String(msg.id || '');
          const clientTempId = msg.clientTempId ? String(msg.clientTempId) : undefined;
          const status = msg.status as SentAdminMessage['status'];
          const error = msg.error ? String(msg.error) : undefined;

          setSentMessages((prev) => {
            const idx = prev.findIndex(
              (m) => m.id === id || (clientTempId && m.clientTempId === clientTempId)
            );
            if (idx === -1) {
              if (!id) return prev;
              return [
                {
                  id,
                  text: String(msg.text || ''),
                  createdAt: Number(msg.createdAt || Date.now()),
                  status,
                  error,
                },
                ...prev,
              ];
            }
            const next = [...prev];
            next[idx] = {
              ...next[idx],
              id: id || next[idx].id,
              status,
              error,
            };
            return next;
          });
          break;
        }

        case 'error': {
          const errText = String(msg.error || 'WebSocket error');
          setDiagnostics((prev) => ({
            ...prev,
            lastError: errText,
          }));
          if (msg.code === 'UNAUTHORIZED') {
            sessionStorage.removeItem(TOKEN_STORAGE_KEY);
            setToken(null);
            setAuthError(errText);
          }
          break;
        }
      }
    },
    [clearVideoStream]
  );

  const connectReceiverWs = useCallback(
    async (loadedConfig: AppConfig, adminToken: string | null) => {
      const wsUrl = loadedConfig.receiverWebSocketUrl;
      const httpBase = wsUrlToHttpBase(wsUrl);
      const addressSpace = getAddressSpaceForUrl(wsUrl);

      const reachability = await checkBackendReachability(httpBase, addressSpace);
      setBackendReady(reachability.reachable);
      if (reachability.requirePassword !== undefined) {
        setRequirePassword(reachability.requirePassword);
      }
      setDiagnostics((prev) => ({
        ...prev,
        targetEndpoint: wsUrl,
        localNetworkPermission: reachability.permission,
        backendReachable: reachability.reachable ? 'PASS' : 'FAIL',
        lastError: reachability.reachable ? null : reachability.message,
      }));

      if (!reachability.reachable) {
        setWsConnected(false);
        return;
      }

      iceServersRef.current = await fetchIceServers(httpBase);

      if (!signallingRef.current) {
        signallingRef.current = new SignallingClient(
          (m) => void handleSignallingMessage(m),
          (state, detail) => {
            if (state === 'open') {
              setWsConnected(true);
              setDiagnostics((prev) => ({
                ...prev,
                websocketConnected: 'PASS',
                lastError: null,
              }));
              signallingRef.current?.send(
                adminToken
                  ? { type: 'receiver-join', token: adminToken }
                  : { type: 'receiver-join' }
              );
            } else if (state === 'error' || state === 'closed') {
              setWsConnected(false);
              setSenderOnline(false);
              setSenderSharing(false);
              clearVideoStream();
              setDiagnostics((prev) => ({
                ...prev,
                websocketConnected: 'FAIL',
                receiverAuthenticated: 'PENDING',
                senderRegistered: 'PENDING',
                lastError: detail || prev.lastError,
              }));
            }
          }
        );
      }

      signallingRef.current.connect(wsUrl);
    },
    [clearVideoStream, handleSignallingMessage]
  );

  useEffect(() => {
    let cancelled = false;

    async function init() {
      try {
        const cfg = await loadAppConfig();
        if (cancelled) return;
        setConfig(cfg);
        setDiagnostics((prev) => ({
          ...prev,
          targetEndpoint: cfg.receiverWebSocketUrl,
        }));

        const httpBase = wsUrlToHttpBase(cfg.receiverWebSocketUrl);
        const reachability = await checkBackendReachability(
          httpBase,
          getAddressSpaceForUrl(cfg.receiverWebSocketUrl)
        );
        if (cancelled) return;

        setBackendReady(reachability.reachable);
        const needsPw = Boolean(reachability.requirePassword);
        setRequirePassword(needsPw);

        setDiagnostics((prev) => ({
          ...prev,
          localNetworkPermission: reachability.permission,
          backendReachable: reachability.reachable ? 'PASS' : 'FAIL',
          lastError: reachability.reachable ? null : reachability.message,
        }));

        if (reachability.reachable && (!needsPw || token)) {
          await connectReceiverWs(cfg, needsPw ? token : null);
        }
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        setDiagnostics((prev) => ({
          ...prev,
          backendReachable: 'FAIL',
          lastError: msg,
        }));
      }
    }

    void init();

    return () => {
      cancelled = true;
      clearVideoStream();
      signallingRef.current?.disconnect(true);
    };
  }, [clearVideoStream, connectReceiverWs, token]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!config) return;
    setAuthError(null);
    setLoggingIn(true);

    try {
      const httpBase = wsUrlToHttpBase(config.receiverWebSocketUrl);
      const res = await fetch(`${httpBase}/api/admin/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });

      const data = (await res.json()) as {
        ok: boolean;
        token?: string;
        error?: string;
      };

      if (!res.ok || !data.ok || !data.token) {
        setAuthError(data.error || 'Authentication failed.');
        setDiagnostics((prev) => ({
          ...prev,
          receiverAuthenticated: 'FAIL',
          lastError: data.error || 'Authentication failed.',
        }));
        return;
      }

      sessionStorage.setItem(TOKEN_STORAGE_KEY, data.token);
      setToken(data.token);
      setPassword('');
      await connectReceiverWs(config, data.token);
    } catch (err) {
      const msg =
        err instanceof Error
          ? `Cannot reach laptop backend for login: ${err.message}`
          : 'Login request failed.';
      setAuthError(msg);
      setDiagnostics((prev) => ({
        ...prev,
        backendReachable: 'FAIL',
        lastError: msg,
      }));
    } finally {
      setLoggingIn(false);
    }
  };

  const handleDisconnect = async () => {
    const currentToken = token;
    clearVideoStream();
    signallingRef.current?.disconnect(true);
    signallingRef.current = null;
    setWsConnected(false);
    setSenderOnline(false);
    setSenderSharing(false);
    setSentMessages([]);
    sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    setToken(null);

    if (config && currentToken) {
      try {
        const httpBase = wsUrlToHttpBase(config.receiverWebSocketUrl);
        await fetch(`${httpBase}/api/admin/logout`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${currentToken}` },
        });
      } catch {
        // Ignore logout network error
      }
    }
  };

  const handleFullscreen = async () => {
    const el = videoContainerRef.current || videoRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await el.requestFullscreen();
      }
    } catch {
      // Ignore fullscreen error
    }
  };

  const handleSendMessage = (text: string) => {
    const clientTempId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setSentMessages((prev) => [
      {
        id: clientTempId,
        clientTempId,
        text,
        createdAt: Date.now(),
        status: 'sending',
      },
      ...prev,
    ]);

    const sent = signallingRef.current?.send({
      type: 'admin-message',
      text,
      clientTempId,
    });

    if (!sent) {
      setSentMessages((prev) =>
        prev.map((m) =>
          m.id === clientTempId
            ? { ...m, status: 'failed', error: 'WebSocket is not connected.' }
            : m
        )
      );
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-white">
              Receiver Dashboard (/admin)
            </h1>
            <p className="text-xs text-slate-400">
              Laptop local receiver &amp; administrator control panel
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2 rounded-full border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs">
              {wsConnected ? (
                <>
                  <Wifi className="h-3.5 w-3.5 text-emerald-400" />
                  <span className="text-emerald-300">Local Backend Connected</span>
                </>
              ) : (
                <>
                  <WifiOff className="h-3.5 w-3.5 text-rose-400" />
                  <span className="text-rose-300">Disconnected</span>
                </>
              )}
            </div>

            {wsConnected && (
              <button
                type="button"
                onClick={() => void handleDisconnect()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3.5 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/25 transition"
              >
                <Power className="h-3.5 w-3.5" />
                Disconnect
              </button>
            )}
          </div>
        </header>

        {!backendReady ? (
          <div className="mx-auto mt-10 max-w-lg rounded-2xl border border-amber-500/30 bg-slate-900/80 p-6 text-center shadow-xl">
            <h2 className="text-lg font-semibold text-white">
              Laptop Backend Not Running Yet
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-slate-300">
              Double-click <code>Launch-ScreenShare.bat</code> in your project folder to start the local backend server, then click retry.
            </p>
            <button
              type="button"
              onClick={() => config && void connectReceiverWs(config, token)}
              className="mt-4 rounded-lg bg-sky-500 px-5 py-2.5 text-sm font-semibold text-slate-950 hover:bg-sky-400 transition"
            >
              Retry Connection
            </button>
          </div>
        ) : requirePassword && !token ? (
          <div className="mx-auto mt-10 max-w-md rounded-2xl border border-slate-800 bg-slate-900/80 p-6 shadow-xl">
            <div className="flex items-center gap-2.5 text-sky-400">
              <Lock className="h-5 w-5" />
              <h2 className="text-lg font-semibold text-white">
                Administrator Login
              </h2>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Enter the <code>ADMIN_PASSWORD</code> configured in your laptop&apos;s{' '}
              <code>.env</code> file.
            </p>

            {authError && (
              <div className="mt-4 flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                <span>{authError}</span>
              </div>
            )}

            <form onSubmit={handleLogin} className="mt-5 space-y-4">
              <div>
                <label
                  htmlFor="admin-password"
                  className="block text-xs font-medium text-slate-300"
                >
                  Admin Password
                </label>
                <input
                  id="admin-password"
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter administrator password"
                  className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-sky-500 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={loggingIn || !config}
                className="w-full rounded-lg bg-sky-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50 transition"
              >
                {loggingIn ? 'Authenticating...' : 'Sign In & Connect'}
              </button>
            </form>
          </div>
        ) : (
          <div className="mt-6 grid gap-6 lg:grid-cols-3">
            <div className="lg:col-span-2 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm">
                  <span
                    className={`h-2.5 w-2.5 rounded-full ${
                      receivingVideo
                        ? 'bg-emerald-400 animate-pulse'
                        : senderOnline
                        ? 'bg-sky-400'
                        : 'bg-amber-400'
                    }`}
                  />
                  <span className="font-medium text-slate-200">
                    {receivingVideo
                      ? 'Receiving live full-screen video'
                      : senderSharing
                      ? 'Negotiating WebRTC video...'
                      : senderOnline
                      ? 'Sender connected — waiting for them to start sharing'
                      : 'Waiting for sender to open the root link...'}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => void handleFullscreen()}
                  disabled={!receivingVideo}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40 transition"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                  Fullscreen
                </button>
              </div>

              <div
                ref={videoContainerRef}
                className="relative aspect-video w-full overflow-hidden rounded-xl border border-slate-800 bg-black flex items-center justify-center"
              >
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className={`h-full w-full object-contain ${
                    receivingVideo ? 'block' : 'hidden'
                  }`}
                />
                {receivingVideo && needsTapToPlay && (
                  <button
                    type="button"
                    onClick={() => {
                      if (videoRef.current) {
                        void videoRef.current
                          .play()
                          .then(() => setNeedsTapToPlay(false))
                          .catch(() => {});
                      }
                    }}
                    className="absolute inset-0 flex items-center justify-center bg-black/70 text-sm font-semibold text-white"
                  >
                    Tap to Play Live Screen
                  </button>
                )}
                {!receivingVideo && (
                  <div className="flex flex-col items-center gap-2 px-6 text-center text-slate-500">
                    <Monitor className="h-10 w-10 text-slate-700" />
                    <p className="text-sm font-medium text-slate-400">
                      No active screen stream
                    </p>
                    <p className="text-xs text-slate-500">
                      Once your friend opens the root URL and selects Entire Screen, the live feed will appear here automatically.
                    </p>
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-6">
              <MessageComposer
                senderOnline={senderOnline}
                messages={sentMessages}
                onSendMessage={handleSendMessage}
              />
            </div>
          </div>
        )}

        <div className="mt-8">
          <DiagnosticsPanel
            diagnostics={diagnostics}
            role="receiver"
            onRetest={
              config
                ? () => void connectReceiverWs(config, token)
                : undefined
            }
          />
        </div>
      </main>
    </div>
  );
};

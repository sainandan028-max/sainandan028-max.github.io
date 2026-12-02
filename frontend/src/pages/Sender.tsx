import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Monitor,
  MonitorOff,
  ShieldAlert,
  Wifi,
  WifiOff,
  Bell,
  AlertCircle,
  Disc,
} from 'lucide-react';
import { AppConfig, loadAppConfig, wsUrlToHttpBase } from '../config/appConfig';
import {
  checkBackendReachability,
  getAddressSpaceForUrl,
  LNA_PERMISSION_EXPLANATION,
} from '../services/localNetworkAccess';
import { SignallingClient, SignalMessage } from '../services/websocket';
import { captureEntireScreen, stopMediaStream } from '../services/screenCapture';
import { ScreenRecordingUploader } from '../services/screenRecorder';
import { fetchIceServers, WebRTCManager } from '../services/webrtc';
import {
  createInitialDiagnostics,
  DiagnosticsState,
} from '../services/diagnostics';
import { DiagnosticsPanel } from '../components/DiagnosticsPanel';
import {
  AdminMessagePopup,
  IncomingAdminMessage,
} from '../components/AdminMessagePopup';

export const SenderPage: React.FC = () => {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [receiverOnline, setReceiverOnline] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [recordingConsent, setRecordingConsent] = useState(false);
  const [recordingActive, setRecordingActive] = useState(false);
  const [recordingInfo, setRecordingInfo] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string>('Connecting to receiver laptop...');
  const [captureWarning, setCaptureWarning] = useState<string | null>(null);
  const [lnaPromptInfo, setLnaPromptInfo] = useState<string | null>(null);
  const [messageQueue, setMessageQueue] = useState<IncomingAdminMessage[]>([]);
  const [notificationPermission, setNotificationPermission] = useState<
    NotificationPermission | 'unsupported'
  >(
    typeof window !== 'undefined' && 'Notification' in window
      ? Notification.permission
      : 'unsupported'
  );
  const [diagnostics, setDiagnostics] = useState<DiagnosticsState>(() =>
    createInitialDiagnostics()
  );

  const signallingRef = useRef<SignallingClient | null>(null);
  const webrtcRef = useRef<WebRTCManager | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const sharingRef = useRef(false);
  const receiverOnlineRef = useRef(false);
  const peerIdRef = useRef<string | null>(null);
  const displaySurfaceRef = useRef<string>('monitor');
  const recorderRef = useRef<ScreenRecordingUploader | null>(null);
  const configRef = useRef<AppConfig | null>(null);
  const iceServersRef = useRef<RTCIceServer[] | undefined>(undefined);

  useEffect(() => {
    sharingRef.current = sharing;
  }, [sharing]);

  useEffect(() => {
    receiverOnlineRef.current = receiverOnline;
  }, [receiverOnline]);

  useEffect(() => {
    configRef.current = config;
  }, [config]);

  const startWebRTCForStream = useCallback(
    async (stream: MediaStream, displaySurface: string) => {
      const videoTrack = stream.getVideoTracks()[0];
      if (!videoTrack) return;

      const cfg = configRef.current;
      const iceServers =
        iceServersRef.current ||
        (cfg
          ? await fetchIceServers(wsUrlToHttpBase(cfg.senderWebSocketUrl))
          : undefined);

      const webrtc = new WebRTCManager(
        {
          onIceCandidate: (candidate) => {
            signallingRef.current?.send({
              type: 'ice-candidate',
              candidate,
            });
          },
          onConnectionStateChange: (state) => {
            if (state === 'connected') {
              setDiagnostics((prev) => ({
                ...prev,
                webrtcConnected: 'PASS',
                videoReceiving: 'PASS',
              }));
            } else if (state === 'failed' || state === 'disconnected') {
              setDiagnostics((prev) => ({
                ...prev,
                webrtcConnected: 'FAIL',
                videoReceiving: 'FAIL',
                lastError:
                  state === 'failed'
                    ? 'WebRTC peer-to-peer connection failed (likely strict NAT / 4G-5G mobile carrier NAT). Connect both devices to Wi-Fi or configure an authorized TURN relay in .env.'
                    : prev.lastError,
              }));
            }
          },
        },
        iceServers
      );
      webrtcRef.current = webrtc;

      try {
        const offer = await webrtc.createOfferWithTrack(videoTrack, stream);
        signallingRef.current?.send({
          type: 'status',
          sharing: true,
          displaySurface,
        });
        signallingRef.current?.send({
          type: 'offer',
          sdp: offer,
        });
        setDiagnostics((prev) => ({
          ...prev,
          sdpExchanged: 'PASS',
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setCaptureWarning(`Failed to start WebRTC stream: ${msg}`);
        setDiagnostics((prev) => ({ ...prev, lastError: msg }));
      }
    },
    []
  );

  const stopSharingInternal = useCallback((notifyServer = true) => {
    const activeRecorder = recorderRef.current;
    recorderRef.current = null;
    if (activeRecorder) {
      setRecordingActive(false);
      void activeRecorder.stop();
    }

    stopMediaStream(streamRef.current);
    streamRef.current = null;
    webrtcRef.current?.close();
    webrtcRef.current = null;
    setSharing(false);
    setCaptureWarning(null);
    setRecordingInfo(null);

    if (notifyServer) {
      signallingRef.current?.send({
        type: 'status',
        sharing: false,
        displaySurface: null,
      });
    }

    setDiagnostics((prev) => ({
      ...prev,
      webrtcConnected: 'PENDING',
      videoReceiving: 'PENDING',
      sdpExchanged: 'PENDING',
      iceExchanged: 'PENDING',
    }));
  }, []);

  const showBackgroundNotificationIfHidden = useCallback(
    (msg: IncomingAdminMessage) => {
      if (
        typeof document === 'undefined' ||
        !document.hidden ||
        !('Notification' in window) ||
        Notification.permission !== 'granted'
      ) {
        return;
      }

      try {
        const nativeNotif = new Notification('New Message From Admin', {
          body: msg.text,
          tag: `admin-msg-${msg.id}`,
          requireInteraction: true,
        });
        nativeNotif.onclick = () => {
          window.focus();
          nativeNotif.close();
        };
      } catch {
        // Ignore browser notification errors
      }
    },
    []
  );

  const handleSignallingMessage = useCallback(
    async (msg: SignalMessage) => {
      switch (msg.type) {
        case 'joined': {
          peerIdRef.current = msg.peerId ? String(msg.peerId) : null;
          const rxOnline = Boolean(msg.receiverOnline);
          receiverOnlineRef.current = rxOnline;
          setReceiverOnline(rxOnline);
          setDiagnostics((prev) => ({
            ...prev,
            senderRegistered: 'PASS',
            receiverAuthenticated: rxOnline ? 'PASS' : 'PENDING',
          }));
          break;
        }

        case 'status': {
          const rxOnline = Boolean(msg.receiverOnline);
          receiverOnlineRef.current = rxOnline;
          setReceiverOnline(rxOnline);
          setDiagnostics((prev) => ({
            ...prev,
            receiverAuthenticated: rxOnline ? 'PASS' : 'PENDING',
          }));
          if (!rxOnline && sharingRef.current) {
            if (recorderRef.current) {
              // Receiver went offline, but consented recording continues safely
              webrtcRef.current?.close();
              webrtcRef.current = null;
            } else {
              stopSharingInternal(false);
              setStatusBanner('Receiver disconnected. Waiting for receiver...');
            }
          } else if (
            rxOnline &&
            sharingRef.current &&
            streamRef.current &&
            !webrtcRef.current
          ) {
            void startWebRTCForStream(
              streamRef.current,
              displaySurfaceRef.current
            );
          }
          break;
        }

        case 'peer-ready': {
          receiverOnlineRef.current = true;
          setReceiverOnline(true);
          setDiagnostics((prev) => ({
            ...prev,
            receiverAuthenticated: 'PASS',
          }));
          if (sharingRef.current && streamRef.current && !webrtcRef.current) {
            void startWebRTCForStream(
              streamRef.current,
              displaySurfaceRef.current
            );
          }
          break;
        }

        case 'answer': {
          if (msg.sdp) {
            await webrtcRef.current?.handleAnswer(
              msg.sdp as RTCSessionDescriptionInit
            );
            setDiagnostics((prev) => ({
              ...prev,
              sdpExchanged: 'PASS',
            }));
          }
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
          if (msg.role === 'receiver') {
            receiverOnlineRef.current = false;
            setReceiverOnline(false);
            if (recorderRef.current) {
              webrtcRef.current?.close();
              webrtcRef.current = null;
            } else {
              stopSharingInternal(false);
            }
            setDiagnostics((prev) => ({
              ...prev,
              receiverAuthenticated: 'PENDING',
            }));
          }
          break;
        }

        case 'sender-message': {
          const incoming: IncomingAdminMessage = {
            id: String(msg.id || ''),
            text: String(msg.text || ''),
            createdAt: Number(msg.createdAt || Date.now()),
          };
          if (!incoming.id || !incoming.text) break;

          // Confirm delivery to backend (NOT acknowledgement)
          signallingRef.current?.send({
            type: 'message-delivered',
            id: incoming.id,
          });

          setMessageQueue((prev) => {
            if (prev.some((m) => m.id === incoming.id)) return prev;
            return [...prev, incoming];
          });

          showBackgroundNotificationIfHidden(incoming);
          break;
        }

        case 'error': {
          const errText = String(msg.error || 'Unknown backend error');
          setDiagnostics((prev) => ({
            ...prev,
            lastError: errText,
          }));
          setStatusBanner(errText);
          break;
        }
      }
    },
    [showBackgroundNotificationIfHidden, startWebRTCForStream, stopSharingInternal]
  );

  const connectToBackend = useCallback(async (loadedConfig: AppConfig) => {
    const wsUrl = loadedConfig.senderWebSocketUrl;
    const httpBase = wsUrlToHttpBase(wsUrl);
    const addressSpace = getAddressSpaceForUrl(wsUrl);

    setLnaPromptInfo(addressSpace === 'public' ? null : LNA_PERMISSION_EXPLANATION);
    setStatusBanner('Checking laptop backend reachability...');

    const reachability = await checkBackendReachability(httpBase, addressSpace);
    setDiagnostics((prev) => ({
      ...prev,
      targetEndpoint: wsUrl,
      localNetworkPermission: reachability.permission,
      backendReachable: reachability.reachable ? 'PASS' : 'FAIL',
      lastError: reachability.reachable ? null : reachability.message,
    }));

    if (!reachability.reachable) {
      setWsConnected(false);
      setStatusBanner(reachability.message);
      return;
    }

    setLnaPromptInfo(null);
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
            signallingRef.current?.send({ type: 'sender-join' });
          } else if (state === 'error' || state === 'closed') {
            setWsConnected(false);
            setReceiverOnline(false);
            setMessageQueue([]);
            stopSharingInternal(false);
            setDiagnostics((prev) => ({
              ...prev,
              websocketConnected: 'FAIL',
              senderRegistered: 'PENDING',
              receiverAuthenticated: 'PENDING',
              lastError: detail || prev.lastError,
            }));
          }
        }
      );
    }

    signallingRef.current.connect(wsUrl);
  }, [handleSignallingMessage, stopSharingInternal]);

  useEffect(() => {
    let cancelled = false;

    async function init() {
      try {
        const cfg = await loadAppConfig();
        if (cancelled) return;
        setConfig(cfg);
        setDiagnostics((prev) => ({
          ...prev,
          targetEndpoint: cfg.senderWebSocketUrl,
        }));
        await connectToBackend(cfg);
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        setStatusBanner(msg);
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
      stopSharingInternal(false);
      signallingRef.current?.disconnect(true);
    };
  }, [connectToBackend, stopSharingInternal]);

  const handleStartSharing = async () => {
    if (!wsConnected || sharing || (!receiverOnline && !recordingConsent)) return;
    setCaptureWarning(null);
    setRecordingInfo(null);
    setDiagnostics((prev) => ({ ...prev, lastError: null }));

    const capture = await captureEntireScreen();
    if (!capture.ok) {
      setCaptureWarning(capture.message);
      setDiagnostics((prev) => ({ ...prev, lastError: capture.message }));
      return;
    }

    if (capture.warning) {
      setCaptureWarning(capture.warning);
    }

    streamRef.current = capture.stream;
    displaySurfaceRef.current = capture.displaySurface;
    setSharing(true);

    capture.track.onended = () => {
      stopSharingInternal(true);
    };

    if (recordingConsent && peerIdRef.current && configRef.current) {
      try {
        const httpBase = wsUrlToHttpBase(configRef.current.senderWebSocketUrl);
        const uploader = new ScreenRecordingUploader(httpBase, peerIdRef.current);
        const { fileName } = await uploader.start(capture.stream);
        recorderRef.current = uploader;
        setRecordingActive(true);
        setRecordingInfo(`Recording active (consented) — saving to ${fileName}`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setCaptureWarning(`Recording failed to start: ${msg}`);
      }
    }

    if (receiverOnlineRef.current) {
      await startWebRTCForStream(capture.stream, capture.displaySurface);
    } else {
      signallingRef.current?.send({
        type: 'status',
        sharing: true,
        displaySurface: capture.displaySurface,
      });
    }
  };

  const handleAcknowledgeMessage = (messageId: string) => {
    signallingRef.current?.send({
      type: 'message-acknowledge',
      id: messageId,
    });
    setMessageQueue((prev) => prev.filter((m) => m.id !== messageId));
  };

  const handleEnableNotifications = async () => {
    if (!('Notification' in window)) return;
    try {
      const perm = await Notification.requestPermission();
      setNotificationPermission(perm);
    } catch {
      // Ignore
    }
  };

  const currentStatusText = !wsConnected
    ? statusBanner
    : sharing && !receiverOnline && recordingActive
    ? 'Recording consented copy — Waiting for receiver to view live'
    : !receiverOnline && !recordingConsent
    ? 'Waiting for receiver'
    : !receiverOnline && recordingConsent
    ? 'Ready to share & record (receiver currently offline)'
    : sharing
    ? 'Sharing entire screen live'
    : 'Receiver online — Ready to share';

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <AdminMessagePopup
        queue={messageQueue}
        onAcknowledge={handleAcknowledgeMessage}
      />

      <main className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 shadow-xl">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-5">
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-white">
                Live Screen Share
              </h1>
              <p className="mt-1 text-sm text-slate-400">
                Share your entire screen directly with the receiver&apos;s laptop.
              </p>
            </div>

            <div className="flex items-center gap-2 rounded-full border border-slate-700 bg-slate-950 px-3.5 py-1.5 text-xs font-medium">
              {wsConnected ? (
                <>
                  <Wifi className="h-3.5 w-3.5 text-emerald-400" />
                  <span className="text-emerald-300">Backend Connected</span>
                </>
              ) : (
                <>
                  <WifiOff className="h-3.5 w-3.5 text-rose-400" />
                  <span className="text-rose-300">Backend Disconnected</span>
                </>
              )}
            </div>
          </div>

          {lnaPromptInfo && !wsConnected && (
            <div className="mt-5 flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-200">
              <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
              <div>
                <div className="font-semibold text-amber-100">
                  Local Network Permission Notice
                </div>
                <p className="mt-1 text-xs leading-relaxed text-amber-200/90">
                  {lnaPromptInfo}
                </p>
              </div>
            </div>
          )}

          <div className="mt-6 rounded-xl border border-slate-800 bg-slate-950/70 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-xs font-medium uppercase tracking-wider text-slate-400">
                  Status
                </div>
                <div className="mt-1 flex items-center gap-2.5">
                  <span
                    className={`h-2.5 w-2.5 rounded-full ${
                      sharing
                        ? 'bg-emerald-400 animate-pulse'
                        : receiverOnline
                        ? 'bg-sky-400'
                        : 'bg-amber-400'
                    }`}
                  />
                  <span className="text-base font-semibold text-white">
                    {currentStatusText}
                  </span>
                </div>
              </div>

              {notificationPermission === 'default' && (
                <button
                  type="button"
                  onClick={handleEnableNotifications}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 transition"
                >
                  <Bell className="h-3.5 w-3.5 text-amber-300" />
                  Enable Background Message Alerts
                </button>
              )}
            </div>

            {captureWarning && (
              <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                <span>{captureWarning}</span>
              </div>
            )}

            {recordingInfo && (
              <div className="mt-4 flex items-center gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">
                <Disc className="h-4 w-4 shrink-0 text-rose-400 animate-pulse" />
                <span>{recordingInfo}</span>
              </div>
            )}

            <label className="mt-5 flex cursor-pointer items-start gap-3 rounded-lg border border-slate-800 bg-slate-900/60 p-3.5 text-xs text-slate-300 hover:border-slate-700">
              <input
                type="checkbox"
                checked={recordingConsent}
                disabled={sharing}
                onChange={(e) => setRecordingConsent(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-950 text-emerald-500 focus:ring-emerald-500 disabled:opacity-50"
              />
              <span>
                <strong className="text-slate-100">
                  Allow recording (Optional):
                </strong>{' '}
                I consent to saving a video copy of this screen share on the
                receiver&apos;s laptop (continues recording even if the receiver
                goes offline).
              </span>
            </label>

            <div className="mt-4 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={handleStartSharing}
                disabled={!wsConnected || sharing || (!receiverOnline && !recordingConsent)}
                className="inline-flex flex-1 min-w-[200px] items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 py-3.5 text-sm font-bold text-slate-950 hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40 transition"
              >
                <Monitor className="h-4 w-4" />
                Start Full Screen Sharing
              </button>

              <button
                type="button"
                onClick={() => stopSharingInternal(true)}
                disabled={!sharing}
                className="inline-flex items-center justify-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/15 px-5 py-3.5 text-sm font-semibold text-rose-200 hover:bg-rose-500/25 disabled:cursor-not-allowed disabled:opacity-40 transition"
              >
                <MonitorOff className="h-4 w-4" />
                Stop Sharing
              </button>
            </div>

            <p className="mt-4 text-xs text-slate-400">
              When prompted by your browser, select{' '}
              <strong className="text-slate-200">Entire Screen</strong> (not a single tab or window).
            </p>
          </div>
        </div>

        <div className="mt-6">
          <DiagnosticsPanel
            diagnostics={diagnostics}
            role="sender"
            onRetest={config ? () => void connectToBackend(config) : undefined}
          />
        </div>
      </main>
    </div>
  );
};

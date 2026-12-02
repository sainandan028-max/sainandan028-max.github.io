import { LocalNetworkPermissionState } from './localNetworkAccess';

export type CheckStatus = 'PASS' | 'FAIL' | 'PENDING';

export interface DiagnosticsState {
  websiteAccessible: CheckStatus;
  localNetworkPermission: LocalNetworkPermissionState;
  backendReachable: CheckStatus;
  websocketConnected: CheckStatus;
  senderRegistered: CheckStatus;
  receiverAuthenticated: CheckStatus;
  sdpExchanged: CheckStatus;
  iceExchanged: CheckStatus;
  webrtcConnected: CheckStatus;
  videoReceiving: CheckStatus;
  lastError: string | null;
  targetEndpoint: string;
}

export function createInitialDiagnostics(targetEndpoint = ''): DiagnosticsState {
  return {
    websiteAccessible: typeof window !== 'undefined' ? 'PASS' : 'PENDING',
    localNetworkPermission: 'UNKNOWN',
    backendReachable: 'PENDING',
    websocketConnected: 'PENDING',
    senderRegistered: 'PENDING',
    receiverAuthenticated: 'PENDING',
    sdpExchanged: 'PENDING',
    iceExchanged: 'PENDING',
    webrtcConnected: 'PENDING',
    videoReceiving: 'PENDING',
    lastError: null,
    targetEndpoint,
  };
}

export function formatDiagnosticSummary(diag: DiagnosticsState, role: 'sender' | 'receiver') {
  const website = diag.websiteAccessible === 'PASS' ? 'PASS' : 'FAIL';
  const backend =
    diag.backendReachable === 'PASS'
      ? 'PASS'
      : diag.backendReachable === 'PENDING'
      ? 'CHECKING'
      : 'FAIL';
  const localNetwork = diag.localNetworkPermission;
  const websocket =
    diag.websocketConnected === 'PASS'
      ? 'CONNECTED'
      : diag.websocketConnected === 'PENDING'
      ? 'WAITING'
      : 'FAILED';
  const sender = diag.senderRegistered === 'PASS' ? 'ONLINE' : 'OFFLINE';
  const receiver = diag.receiverAuthenticated === 'PASS' ? 'ONLINE' : 'OFFLINE';
  const webrtc =
    diag.webrtcConnected === 'PASS'
      ? 'CONNECTED'
      : diag.webrtcConnected === 'PENDING'
      ? 'WAITING'
      : 'FAILED';
  const video = diag.videoReceiving === 'PASS' ? 'RECEIVING' : 'NOT RECEIVING';

  const reportLines = [
    `=== LIVE SCREEN SHARE DIAGNOSTIC REPORT (${role.toUpperCase()}) ===`,
    `Timestamp: ${new Date().toISOString()}`,
    `Origin: ${typeof window !== 'undefined' ? window.location.origin : 'unknown'}`,
    `Target Backend WS: ${diag.targetEndpoint || 'not configured'}`,
    `User Agent: ${typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown'}`,
    '',
    '--- Summary ---',
    `Website: ${website}`,
    `Backend: ${backend}`,
    `Local network permission: ${localNetwork}`,
    `WebSocket: ${websocket}`,
    `Sender: ${sender}`,
    `Receiver: ${receiver}`,
    `WebRTC: ${webrtc}`,
    `Video: ${video}`,
    '',
    '--- Detailed Checks ---',
    `1. GitHub Pages / Website accessibility: ${diag.websiteAccessible}`,
    `2. Local network access: ${diag.localNetworkPermission}`,
    `3. Laptop backend reachability: ${diag.backendReachable}`,
    `4. WebSocket connectivity: ${diag.websocketConnected}`,
    `5. Sender registration: ${diag.senderRegistered}`,
    `6. Receiver authentication: ${diag.receiverAuthenticated}`,
    `7. SDP exchange: ${diag.sdpExchanged}`,
    `8. ICE exchange: ${diag.iceExchanged}`,
    `9. WebRTC connectivity: ${diag.webrtcConnected}`,
    `10. Video reception: ${diag.videoReceiving}`,
    '',
    `Last Error: ${diag.lastError || 'None'}`,
  ];

  return {
    badges: {
      Website: website,
      Backend: backend,
      'Local network permission': localNetwork,
      WebSocket: websocket,
      Sender: sender,
      Receiver: receiver,
      WebRTC: webrtc,
      Video: video,
    },
    reportText: reportLines.join('\n'),
  };
}

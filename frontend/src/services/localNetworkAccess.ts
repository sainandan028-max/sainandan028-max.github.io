export type LocalNetworkPermissionState =
  | 'GRANTED'
  | 'DENIED'
  | 'PROMPT'
  | 'UNSUPPORTED'
  | 'UNKNOWN';

export type AddressSpace = 'local' | 'loopback';

export interface BackendReachabilityResult {
  reachable: boolean;
  permission: LocalNetworkPermissionState;
  requirePassword?: boolean;
  errorType?:
    | 'PERMISSION_DENIED'
    | 'CONNECTION_REFUSED'
    | 'UNREACHABLE_OR_BLOCKED'
    | 'TIMEOUT'
    | 'MIXED_CONTENT'
    | 'UNSUPPORTED_BROWSER'
    | 'UNKNOWN';
  message: string;
  latencyMs?: number;
}

export const LNA_PERMISSION_EXPLANATION =
  "This website needs permission to connect to the screen-sharing server running on the receiver's laptop. Allow this connection to continue.";

export function getAddressSpaceForUrl(wsOrHttpUrl: string): AddressSpace {
  try {
    const parsed = new URL(wsOrHttpUrl);
    const host = parsed.hostname;
    if (host === '127.0.0.1' || host === 'localhost' || host === '::1') {
      return 'loopback';
    }
  } catch {
    // Fallback to local
  }
  return 'local';
}

export async function queryLocalNetworkPermission(): Promise<LocalNetworkPermissionState> {
  if (typeof navigator === 'undefined' || !navigator.permissions?.query) {
    return 'UNSUPPORTED';
  }

  // Try standard & Chromium/Edge permission descriptor names
  const candidateNames = ['local-network-access', 'local-network'];
  for (const name of candidateNames) {
    try {
      const status = await navigator.permissions.query({
        name: name as PermissionName,
      });
      if (status.state === 'granted') return 'GRANTED';
      if (status.state === 'denied') return 'DENIED';
      if (status.state === 'prompt') return 'PROMPT';
    } catch {
      // Browser does not recognize this permission name; try next
    }
  }
  return 'UNKNOWN';
}

export async function checkBackendReachability(
  httpBaseUrl: string,
  addressSpace: AddressSpace,
  timeoutMs = 5000
): Promise<BackendReachabilityResult> {
  const permissionBefore = await queryLocalNetworkPermission();
  if (permissionBefore === 'DENIED') {
    return {
      reachable: false,
      permission: 'DENIED',
      errorType: 'PERMISSION_DENIED',
      message: `${LNA_PERMISSION_EXPLANATION} Browser local network permission is currently DENIED. Allow Local Network Access in browser site settings and reload.`,
    };
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  const start = performance.now();

  try {
    const fetchInit: RequestInit & { targetAddressSpace?: AddressSpace } = {
      method: 'GET',
      mode: 'cors',
      cache: 'no-store',
      signal: controller.signal,
      targetAddressSpace: addressSpace,
    };

    const res = await fetch(`${httpBaseUrl}/api/health`, fetchInit);
    const latencyMs = Math.round(performance.now() - start);
    window.clearTimeout(timer);

    if (!res.ok) {
      return {
        reachable: false,
        permission: 'GRANTED',
        errorType: 'UNKNOWN',
        message: `Backend responded with HTTP ${res.status}.`,
        latencyMs,
      };
    }

    let requirePassword: boolean | undefined;
    try {
      const data = (await res.json()) as { requirePassword?: boolean };
      requirePassword = Boolean(data.requirePassword);
    } catch {
      requirePassword = undefined;
    }

    const permissionAfter = await queryLocalNetworkPermission();
    return {
      reachable: true,
      permission: permissionAfter === 'UNKNOWN' || permissionAfter === 'UNSUPPORTED' ? 'GRANTED' : permissionAfter,
      requirePassword,
      message: `Backend reachable (${latencyMs} ms).`,
      latencyMs,
    };
  } catch (err) {
    window.clearTimeout(timer);
    const permissionAfter = await queryLocalNetworkPermission();

    if (permissionAfter === 'DENIED') {
      return {
        reachable: false,
        permission: 'DENIED',
        errorType: 'PERMISSION_DENIED',
        message: `${LNA_PERMISSION_EXPLANATION} Local network access permission was denied.`,
      };
    }

    if (err instanceof DOMException && err.name === 'AbortError') {
      return {
        reachable: false,
        permission: permissionAfter,
        errorType: 'TIMEOUT',
        message:
          'Connection timed out. The receiver laptop may be asleep, on a different network, or blocked by a firewall / college network policy.',
      };
    }

    if (err instanceof DOMException && err.name === 'SecurityError') {
      return {
        reachable: false,
        permission: permissionAfter,
        errorType: 'MIXED_CONTENT',
        message:
          'Browser blocked the local network connection due to security/mixed-content policy. Use Microsoft Edge or Chrome and allow Local Network Access when prompted.',
      };
    }

    const msg = err instanceof Error ? err.message : String(err);
    return {
      reachable: false,
      permission: permissionAfter,
      errorType: 'UNREACHABLE_OR_BLOCKED',
      message: `Cannot reach laptop backend (${msg}). Ensure the backend server is running on the laptop, both devices are on the same permitted network, and Windows Firewall allows port 8787 on Private networks. If on a college network, the network administrator may need to authorize device-to-device connections.`,
    };
  }
}

/**
 * Creates a WebSocket using targetAddressSpace when supported by the browser (e.g. Microsoft Edge),
 * falling back cleanly to standard WebSocket(url) if the browser rejects the options object.
 */
export function createLocalWebSocket(
  wsUrl: string,
  addressSpace: AddressSpace
): { ws: WebSocket; usedTargetAddressSpace: boolean } {
  const WsConstructor = WebSocket as unknown as {
    new (url: string, options?: { targetAddressSpace?: AddressSpace }): WebSocket;
  };

  try {
    const ws = new WsConstructor(wsUrl, { targetAddressSpace: addressSpace });
    return { ws, usedTargetAddressSpace: true };
  } catch (err) {
    // Browsers without targetAddressSpace support throw TypeError or SyntaxError when 2nd arg is an object
    if (err instanceof TypeError || err instanceof SyntaxError) {
      return { ws: new WebSocket(wsUrl), usedTargetAddressSpace: false };
    }
    throw err;
  }
}

import {
  AddressSpace,
  createLocalWebSocket,
  getAddressSpaceForUrl,
} from './localNetworkAccess';

export type SignalMessage = Record<string, unknown> & { type: string };

type MessageHandler = (msg: SignalMessage) => void;
type StateHandler = (state: 'connecting' | 'open' | 'closed' | 'error', detail?: string) => void;

export class SignallingClient {
  private ws: WebSocket | null = null;
  private heartbeatTimer: number | null = null;
  private onMessage: MessageHandler;
  private onStateChange: StateHandler;
  private manualClose = false;

  constructor(onMessage: MessageHandler, onStateChange: StateHandler) {
    this.onMessage = onMessage;
    this.onStateChange = onStateChange;
  }

  connect(wsUrl: string): { usedTargetAddressSpace: boolean; addressSpace: AddressSpace } {
    this.disconnect(false);
    this.manualClose = false;
    this.onStateChange('connecting');

    const addressSpace = getAddressSpaceForUrl(wsUrl);
    const { ws, usedTargetAddressSpace } = createLocalWebSocket(wsUrl, addressSpace);
    this.ws = ws;

    ws.onopen = () => {
      this.onStateChange('open');
      this.startHeartbeat();
    };

    ws.onmessage = (event) => {
      try {
        const parsed = JSON.parse(String(event.data)) as SignalMessage;
        if (parsed && typeof parsed.type === 'string') {
          this.onMessage(parsed);
        }
      } catch {
        // Ignore malformed frames
      }
    };

    ws.onerror = () => {
      this.onStateChange('error', 'WebSocket connection error.');
    };

    ws.onclose = (event) => {
      this.stopHeartbeat();
      if (!this.manualClose) {
        this.onStateChange(
          'closed',
          event.reason || `WebSocket closed (code ${event.code}).`
        );
      } else {
        this.onStateChange('closed', 'Disconnected');
      }
    };

    return { usedTargetAddressSpace, addressSpace };
  }

  send(payload: SignalMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.ws.send(JSON.stringify(payload));
    return true;
  }

  isOpen(): boolean {
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);
  }

  disconnect(sendGraceful = true): void {
    this.manualClose = true;
    this.stopHeartbeat();
    if (this.ws) {
      if (sendGraceful && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(JSON.stringify({ type: 'disconnect' }));
        } catch {
          // Ignore
        }
      }
      try {
        this.ws.close(1000, 'Client disconnect');
      } catch {
        // Ignore
      }
      this.ws = null;
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = window.setInterval(() => {
      this.send({ type: 'heartbeat', timestamp: Date.now() });
    }, 15000);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }
}

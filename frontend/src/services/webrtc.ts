export interface WebRTCCallbacks {
  onIceCandidate: (candidate: RTCIceCandidateInit) => void;
  onTrack?: (stream: MediaStream) => void;
  onConnectionStateChange?: (state: RTCPeerConnectionState) => void;
  onIceConnectionStateChange?: (state: RTCIceConnectionState) => void;
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

export async function fetchIceServers(httpBaseUrl: string): Promise<RTCIceServer[]> {
  try {
    const headers: Record<string, string> = {};
    if (httpBaseUrl.includes('ngrok')) {
      headers['ngrok-skip-browser-warning'] = 'true';
    }
    const res = await fetch(`${httpBaseUrl}/api/ice-servers`, {
      cache: 'no-store',
      headers,
    });
    if (!res.ok) return DEFAULT_ICE_SERVERS;
    const data = (await res.json()) as { iceServers?: RTCIceServer[] };
    if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
      return data.iceServers;
    }
  } catch {
    // Fallback to default STUN
  }
  return DEFAULT_ICE_SERVERS;
}

export class WebRTCManager {
  private pc: RTCPeerConnection | null = null;
  private pendingRemoteCandidates: RTCIceCandidateInit[] = [];
  private remoteDescriptionSet = false;
  private callbacks: WebRTCCallbacks;
  private iceServers: RTCIceServer[];

  constructor(callbacks: WebRTCCallbacks, iceServers?: RTCIceServer[]) {
    this.callbacks = callbacks;
    this.iceServers =
      iceServers && iceServers.length > 0 ? iceServers : DEFAULT_ICE_SERVERS;
  }

  initPeerConnection(): RTCPeerConnection {
    this.close();

    const pc = new RTCPeerConnection({
      iceServers: this.iceServers,
      iceCandidatePoolSize: 4,
    });

    this.pc = pc;
    this.remoteDescriptionSet = false;
    this.pendingRemoteCandidates = [];

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.callbacks.onIceCandidate(event.candidate.toJSON());
      }
    };

    pc.ontrack = (event) => {
      const stream = event.streams[0] || new MediaStream([event.track]);
      this.callbacks.onTrack?.(stream);
    };

    pc.onconnectionstatechange = () => {
      this.callbacks.onConnectionStateChange?.(pc.connectionState);
    };

    pc.oniceconnectionstatechange = () => {
      this.callbacks.onIceConnectionStateChange?.(pc.iceConnectionState);
    };

    return pc;
  }

  async createOfferWithTrack(track: MediaStreamTrack, stream: MediaStream): Promise<RTCSessionDescriptionInit> {
    const pc = this.initPeerConnection();
    pc.addTrack(track, stream);

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    return pc.localDescription ? pc.localDescription.toJSON() : offer;
  }

  async handleOfferAndCreateAnswer(offer: RTCSessionDescriptionInit): Promise<RTCSessionDescriptionInit> {
    const pc = this.initPeerConnection();
    await pc.setRemoteDescription(new RTCSessionDescription(offer));
    this.remoteDescriptionSet = true;
    await this.flushPendingIceCandidates();

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    return pc.localDescription ? pc.localDescription.toJSON() : answer;
  }

  async handleAnswer(answer: RTCSessionDescriptionInit): Promise<void> {
    if (!this.pc) return;
    await this.pc.setRemoteDescription(new RTCSessionDescription(answer));
    this.remoteDescriptionSet = true;
    await this.flushPendingIceCandidates();
  }

  async addIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    if (!this.pc || !this.remoteDescriptionSet) {
      this.pendingRemoteCandidates.push(candidate);
      return;
    }
    try {
      await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch {
      // Ignore stale or duplicate candidates
    }
  }

  private async flushPendingIceCandidates(): Promise<void> {
    if (!this.pc || !this.remoteDescriptionSet) return;
    const queued = [...this.pendingRemoteCandidates];
    this.pendingRemoteCandidates = [];
    for (const candidate of queued) {
      try {
        await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch {
        // Ignore individual candidate failure
      }
    }
  }

  getConnectionState(): RTCPeerConnectionState | 'closed' {
    return this.pc ? this.pc.connectionState : 'closed';
  }

  close(): void {
    if (this.pc) {
      this.pc.ontrack = null;
      this.pc.onicecandidate = null;
      this.pc.onconnectionstatechange = null;
      this.pc.oniceconnectionstatechange = null;
      try {
        this.pc.close();
      } catch {
        // Ignore
      }
      this.pc = null;
    }
    this.remoteDescriptionSet = false;
    this.pendingRemoteCandidates = [];
  }
}

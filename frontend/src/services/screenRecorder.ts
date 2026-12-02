const PREFERRED_MIME_TYPES = [
  'video/mp4;codecs=avc1.42E01E',
  'video/mp4',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
];

function pickSupportedMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  for (const candidate of PREFERRED_MIME_TYPES) {
    if (MediaRecorder.isTypeSupported(candidate)) {
      return candidate;
    }
  }
  return '';
}

function buildHeaders(
  httpBaseUrl: string,
  extra?: Record<string, string>
): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  if (httpBaseUrl.includes('ngrok')) {
    headers['ngrok-skip-browser-warning'] = 'true';
  }
  return headers;
}

export class ScreenRecordingUploader {
  private httpBaseUrl: string;
  private peerId: string;
  private recordingId: string | null = null;
  private recorder: MediaRecorder | null = null;
  private uploadChain: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(httpBaseUrl: string, peerId: string) {
    this.httpBaseUrl = httpBaseUrl;
    this.peerId = peerId;
  }

  async start(stream: MediaStream): Promise<{ fileName: string }> {
    if (typeof MediaRecorder === 'undefined') {
      throw new Error('MediaRecorder is not supported in this browser.');
    }

    const mimeType = pickSupportedMimeType();
    const startRes = await fetch(`${this.httpBaseUrl}/api/recordings/start`, {
      method: 'POST',
      headers: buildHeaders(this.httpBaseUrl, {
        'Content-Type': 'application/json',
      }),
      body: JSON.stringify({
        peerId: this.peerId,
        consent: true,
        mimeType: mimeType || 'video/webm',
      }),
    });

    const startData = (await startRes.json()) as {
      ok?: boolean;
      recordingId?: string;
      fileName?: string;
      error?: string;
    };

    if (!startRes.ok || !startData.ok || !startData.recordingId) {
      throw new Error(startData.error || 'Failed to start recording on laptop.');
    }

    this.recordingId = startData.recordingId;
    const options: MediaRecorderOptions = mimeType ? { mimeType } : {};
    const recorder = new MediaRecorder(stream, options);
    this.recorder = recorder;

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0 && this.recordingId) {
        const blob = event.data;
        const recId = this.recordingId;
        this.uploadChain = this.uploadChain.then(async () => {
          try {
            await fetch(`${this.httpBaseUrl}/api/recordings/${recId}/chunk`, {
              method: 'POST',
              headers: buildHeaders(this.httpBaseUrl, {
                'Content-Type': 'application/octet-stream',
                'X-Recording-Peer-Id': this.peerId,
              }),
              body: blob,
            });
          } catch {
            // Keep upload chain alive on transient chunk errors
          }
        });
      }
    };

    recorder.start(3000); // Upload chunks every 3 seconds
    return { fileName: startData.fileName || 'recording' };
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;

    if (this.recorder && this.recorder.state !== 'inactive') {
      await new Promise<void>((resolve) => {
        if (!this.recorder) {
          resolve();
          return;
        }
        this.recorder.onstop = () => resolve();
        try {
          this.recorder.stop();
        } catch {
          resolve();
        }
      });
    }

    await this.uploadChain;

    if (this.recordingId) {
      const recId = this.recordingId;
      this.recordingId = null;
      try {
        await fetch(`${this.httpBaseUrl}/api/recordings/${recId}/finish`, {
          method: 'POST',
          headers: buildHeaders(this.httpBaseUrl, {
            'Content-Type': 'application/json',
          }),
          body: JSON.stringify({ peerId: this.peerId }),
        });
      } catch {
        // Backend also auto-finishes on WS disconnect
      }
    }
  }
}

export type ScreenCaptureResult =
  | {
      ok: true;
      stream: MediaStream;
      track: MediaStreamTrack;
      verified: boolean;
      displaySurface: string;
      warning?: string;
    }
  | {
      ok: false;
      reason: 'UNSUPPORTED' | 'CANCELLED' | 'WRONG_SURFACE' | 'ERROR';
      displaySurface?: string;
      message: string;
    };

export async function captureEntireScreen(): Promise<ScreenCaptureResult> {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
    return {
      ok: false,
      reason: 'UNSUPPORTED',
      message:
        'Screen sharing (getDisplayMedia) is not supported in this browser. Use Microsoft Edge or Google Chrome on desktop.',
    };
  }

  let stream: MediaStream;
  try {
    const constraints = {
      video: {
        displaySurface: 'monitor',
      },
      audio: false,
      monitorTypeSurfaces: 'include',
      preferCurrentTab: false,
      selfBrowserSurface: 'exclude',
    } as DisplayMediaStreamOptions & {
      monitorTypeSurfaces?: 'include' | 'exclude';
      preferCurrentTab?: boolean;
      selfBrowserSurface?: 'include' | 'exclude';
    };

    stream = await navigator.mediaDevices.getDisplayMedia(constraints);
  } catch (err) {
    if (err instanceof DOMException && (err.name === 'NotAllowedError' || err.name === 'AbortError')) {
      return {
        ok: false,
        reason: 'CANCELLED',
        message: 'Screen sharing was cancelled or permission was denied.',
      };
    }
    return {
      ok: false,
      reason: 'ERROR',
      message: `Failed to start screen capture: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack) {
    stream.getTracks().forEach((t) => t.stop());
    return {
      ok: false,
      reason: 'ERROR',
      message: 'No video track was returned by the browser.',
    };
  }

  const settings = videoTrack.getSettings() as MediaTrackSettings & {
    displaySurface?: string;
  };
  const surface = settings.displaySurface;

  if (surface === 'monitor') {
    return {
      ok: true,
      stream,
      track: videoTrack,
      verified: true,
      displaySurface: 'monitor',
    };
  }

  if (surface === 'window' || surface === 'browser') {
    // Strictly require Entire Screen / Monitor, not a single window or browser tab
    stream.getTracks().forEach((t) => t.stop());
    return {
      ok: false,
      reason: 'WRONG_SURFACE',
      displaySurface: surface,
      message: `You selected a ${surface === 'browser' ? 'browser tab' : 'single application window'} instead of Entire Screen. Please click "Start Full Screen Sharing" again and choose "Entire Screen" (Monitor).`,
    };
  }

  // Browser did not expose displaySurface metadata — do not falsely claim it was verified
  return {
    ok: true,
    stream,
    track: videoTrack,
    verified: false,
    displaySurface: 'unknown',
    warning:
      'Your browser did not expose displaySurface metadata to verify the selected source. Please ensure you selected "Entire Screen" in the browser prompt.',
  };
}

export function stopMediaStream(stream: MediaStream | null): void {
  if (!stream) return;
  stream.getTracks().forEach((track) => {
    try {
      track.stop();
    } catch {
      // Ignore
    }
  });
}

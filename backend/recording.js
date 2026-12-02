const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const DEFAULT_RECORDINGS_DIR = path.resolve(__dirname, '..', 'recordings');

function formatTimestampForFilename(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    date.getFullYear() +
    pad(date.getMonth() + 1) +
    pad(date.getDate()) +
    '-' +
    pad(date.getHours()) +
    pad(date.getMinutes()) +
    pad(date.getSeconds())
  );
}

function getExtensionForMimeType(mimeType = '') {
  if (typeof mimeType === 'string' && mimeType.toLowerCase().includes('mp4')) {
    return 'mp4';
  }
  return 'webm';
}

class RecordingManager {
  constructor(recordingsDir = DEFAULT_RECORDINGS_DIR) {
    this.recordingsDir = recordingsDir;
    this.activeRecordings = new Map(); // id -> { id, peerId, filePath, fileName, writeStream, mimeType, bytesWritten, startedAt }
  }

  ensureDir() {
    fs.mkdirSync(this.recordingsDir, { recursive: true });
  }

  startRecording(peerId, mimeType) {
    this.ensureDir();
    const id = crypto.randomUUID();
    const ext = getExtensionForMimeType(mimeType);
    const fileName = `screen-${formatTimestampForFilename()}-${id.slice(0, 6)}.${ext}`;
    const filePath = path.join(this.recordingsDir, fileName);
    const writeStream = fs.createWriteStream(filePath);

    const record = {
      id,
      peerId,
      fileName,
      filePath,
      writeStream,
      mimeType: mimeType || 'video/webm',
      bytesWritten: 0,
      startedAt: Date.now(),
    };
    this.activeRecordings.set(id, record);
    return record;
  }

  appendChunk(id, peerId, buffer) {
    const record = this.activeRecordings.get(id);
    if (!record) {
      return { ok: false, status: 404, error: 'Recording session not found.' };
    }
    if (record.peerId !== peerId) {
      return { ok: false, status: 403, error: 'Peer ID mismatch for recording.' };
    }
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      return { ok: true, bytesWritten: record.bytesWritten };
    }

    record.writeStream.write(buffer);
    record.bytesWritten += buffer.length;
    return { ok: true, bytesWritten: record.bytesWritten };
  }

  finishRecording(id, peerId, convertToMp4 = true) {
    const record = this.activeRecordings.get(id);
    if (!record) {
      return Promise.resolve({ ok: false, status: 404, error: 'Recording session not found.' });
    }
    if (peerId && record.peerId !== peerId) {
      return Promise.resolve({ ok: false, status: 403, error: 'Peer ID mismatch for recording.' });
    }

    this.activeRecordings.delete(id);

    return new Promise((resolve) => {
      record.writeStream.end(() => {
        const result = {
          ok: true,
          fileName: record.fileName,
          filePath: record.filePath,
          bytesWritten: record.bytesWritten,
          mp4Queued: false,
        };

        if (convertToMp4 && record.filePath.endsWith('.webm') && record.bytesWritten > 0) {
          const mp4Path = record.filePath.replace(/\.webm$/i, '.mp4');
          try {
            const ff = spawn(
              'ffmpeg',
              ['-y', '-i', record.filePath, '-c:v', 'libx264', '-preset', 'veryfast', '-movflags', '+faststart', mp4Path],
              { stdio: 'ignore', detached: false }
            );
            ff.on('error', () => {
              // ffmpeg unavailable; keep .webm safely
            });
            ff.on('exit', (code) => {
              if (code === 0 && fs.existsSync(mp4Path)) {
                try {
                  fs.unlinkSync(record.filePath);
                } catch {
                  // Ignore cleanup error
                }
              }
            });
            result.mp4Queued = true;
            result.fileName = path.basename(mp4Path);
          } catch {
            // Keep .webm if spawn fails
          }
        }

        resolve(result);
      });
    });
  }

  finishAllForPeer(peerId) {
    const tasks = [];
    for (const [id, rec] of this.activeRecordings.entries()) {
      if (rec.peerId === peerId) {
        tasks.push(this.finishRecording(id, peerId, true));
      }
    }
    return Promise.all(tasks);
  }
}

module.exports = {
  RecordingManager,
  DEFAULT_RECORDINGS_DIR,
};

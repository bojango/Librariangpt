const interval = 180;

async function detector() {
  const fallback = async canvas => (await import(new URL('./isbn-decoder.js?v=134', import.meta.url))).decodeEan13(canvas);
  try {
    const Native = globalThis.BarcodeDetector;
    if ((await Native?.getSupportedFormats())?.includes('ean_13')) {
      const native = new Native({ formats: ['ean_13'] });
      let read = async canvas => (await native.detect(canvas)).map(hit => hit.rawValue);
      return async canvas => {
        try { return await read(canvas); }
        catch (error) {
          if (read === fallback) throw error;
          read = fallback;
          return read(canvas);
        }
      };
    }
  } catch { /* Native detection is optional. */ }
  return fallback;
}

function stopTracks(stream) {
  stream?.getTracks().forEach(track => track.stop());
}

export function createIsbnCamera(video, { onFrame, onState }) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  let stream, timer, epoch = 0, isPaused = false;

  function stop() {
    epoch += 1;
    clearTimeout(timer);
    stopTracks(stream);
    stream = null;
    if (video.srcObject) video.srcObject = null;
  }

  async function start() {
    stop();
    if (document.hidden || !video.isConnected) return;
    if (!navigator.mediaDevices?.getUserMedia || !context) {
      onState('Camera scanning is unavailable here. Enter the ISBN below.');
      return;
    }
    const request = epoch;
    const current = () => request === epoch && video.isConnected && !document.hidden;
    onState('Starting camera…');
    try {
      const fresh = await navigator.mediaDevices.getUserMedia({ audio: false, video: {
        facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 }
      } });
      if (!current()) { stopTracks(fresh); return; }
      stream = fresh;
      for (const track of stream.getVideoTracks()) track.addEventListener('ended', () => {
        if (!current()) return;
        stop();
        onState('Camera stopped. Start it again or enter the ISBN below.');
      }, { once: true });
      video.srcObject = stream;
      await video.play();
      if (!current()) return;
      const read = await detector();
      if (!current()) return;
      onState('Centre the book barcode in the frame.');

      const scan = async () => {
        if (!current()) { if (request === epoch) stop(); return; }
        try {
          if (!isPaused && video.readyState >= 2 && video.videoWidth && video.videoHeight) {
            const rect = video.getBoundingClientRect();
            const scale = Math.max(rect.width / video.videoWidth, rect.height / video.videoHeight);
            const sourceWidth = Math.round(rect.width * 0.9 / scale);
            const sourceHeight = Math.round(rect.height * 0.48 / scale);
            if (!sourceWidth || !sourceHeight) { timer = setTimeout(scan, interval); return; }
            canvas.width = Math.min(sourceWidth, 900);
            canvas.height = Math.max(1, Math.round(sourceHeight * canvas.width / sourceWidth));
            context.drawImage(video, (video.videoWidth - sourceWidth) / 2, (video.videoHeight - sourceHeight) / 2,
              sourceWidth, sourceHeight, 0, 0, canvas.width, canvas.height);
            const hits = await read(canvas);
            if (current() && !isPaused) onFrame(hits);
          }
        } catch {
          if (current()) { stop(); onState('The barcode reader could not load. Try the camera again or enter the ISBN.'); }
          return;
        }
        if (current()) timer = setTimeout(scan, interval);
      };
      void scan();
    } catch (error) {
      if (!current()) return;
      stop();
      onState(error?.name === 'NotAllowedError' || error?.name === 'SecurityError'
        ? 'Camera access was denied. Allow it in browser settings or enter the ISBN below.'
        : 'Camera is unavailable. Try again or enter the ISBN below.');
    }
  }

  return { start, stop, pause: value => { isPaused = value; } };
}

import { BarcodeDetector, prepareZXingModule } from 'barcode-detector/ponyfill';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import { Popup } from 'konsta/react';
import { NavButton, SearchField } from './bars';
import { Sym } from './Sym';

let prepared = false;
function detector(): BarcodeDetector {
  if (!prepared) {
    // Serve the barcode reader from this app (works offline) instead of a CDN.
    prepareZXingModule({ overrides: { locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? wasmUrl : prefix + path) } });
    prepared = true;
  }
  return new BarcodeDetector({ formats: ['ean_13', 'upc_a', 'ean_8', 'upc_e'] });
}

/** The barcode in a photo, or null. Tries a 2000px copy first (quick), then the full photo. */
async function readPhoto(file: File): Promise<string | null> {
  const bitmap = await createImageBitmap(file);
  const d = detector();
  const k = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
  if (k < 1) {
    const c = document.createElement('canvas');
    c.width = Math.round(bitmap.width * k);
    c.height = Math.round(bitmap.height * k);
    c.getContext('2d')?.drawImage(bitmap, 0, 0, c.width, c.height);
    const small = await d.detect(c);
    if (small[0]?.rawValue) return small[0].rawValue;
  }
  return (await d.detect(bitmap))[0]?.rawValue ?? null;
}

/** The back camera, asked for right in the tap (iOS is less likely to ask permission again then). */
const openCamera = (): Promise<MediaStream> =>
  navigator.mediaDevices?.getUserMedia
    ? navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
    : Promise.reject(new Error('No camera'));

/**
 * Barcode scanning with a live viewfinder: point the camera at a barcode and it's read on its own,
 * no photo to take. Call `scan` straight from a tap. If the camera can't start, the shutter takes
 * a photo to read instead, and the search button types the number.
 */
export function useScanner(onCode: (code: string) => void): [scan: () => void, element: ReactNode] {
  const handler = useRef(onCode);
  handler.current = onCode;
  const [camera, setCamera] = useState<Promise<MediaStream> | null>(null);

  const scan = () => {
    const stream = openCamera();
    stream.catch(() => undefined); // shown by the scanner
    setCamera(stream);
  };
  const close = () => {
    camera?.then((s) => s.getTracks().forEach((t) => t.stop())).catch(() => undefined);
    setCamera(null);
  };
  const element = (
    <Scanner
      camera={camera}
      onClose={close}
      onCode={(c) => {
        close();
        handler.current(c);
      }}
    />
  );
  return [scan, element];
}

/**
 * Full-screen camera scanner, laid out like the Camera app: X to close (top left), a search
 * button that opens a field to type the barcode (top right), the viewfinder in the middle while
 * the camera runs, and a round shutter at the bottom to read a photo instead.
 */
function Scanner({ camera, onClose, onCode }: { camera: Promise<MediaStream> | null; onClose: () => void; onCode: (code: string) => void }) {
  const opened = camera !== null;
  const video = useRef<HTMLVideoElement>(null);
  const found = useRef(onCode);
  found.current = onCode;
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const [typing, setTyping] = useState(false);
  const [manual, setManual] = useState('');

  // Fill the whole screen with the camera, cropping the edges (like object-fit: cover, which iOS
  // ignores for a live camera video in this sheet, leaving black bands above and below). Checked
  // every frame while the scanner is open: iOS reports the camera's size whenever it gets round
  // to it (after the permission prompt, after it warms up), so no single event can be relied on.
  useEffect(() => {
    if (!opened) return;
    let raf = 0;
    let last = '';
    const cover = () => {
      raf = requestAnimationFrame(cover);
      const v = video.current;
      const box = v?.parentElement;
      if (!v || !box || !v.videoWidth || !v.videoHeight) return;
      const { clientWidth: w, clientHeight: h } = box;
      const k = Math.max(w / v.videoWidth, h / v.videoHeight);
      const vw = Math.ceil(v.videoWidth * k);
      const vh = Math.ceil(v.videoHeight * k);
      const key = `${vw}x${vh}@${w}x${h}`;
      if (key === last) return;
      last = key;
      Object.assign(v.style, { width: `${vw}px`, height: `${vh}px`, left: `${(w - vw) / 2}px`, top: `${(h - vh) / 2}px` });
    };
    raf = requestAnimationFrame(cover);
    return () => cancelAnimationFrame(raf);
  }, [opened]);

  // Run the camera and read every frame it can until a barcode turns up.
  useEffect(() => {
    if (!camera) return;
    let stopped = false;
    let timer: number | undefined;
    const d = detector();
    setError(null);
    setLive(false);
    setTyping(false);
    setManual('');
    (async () => {
      try {
        const stream = await camera;
        const v = video.current;
        if (stopped || !v) return;
        v.srcObject = stream;
        await v.play();
        if (stopped) return;
        setLive(true);
        const tick = async () => {
          if (stopped || !video.current) return;
          try {
            const code = (await d.detect(video.current))[0]?.rawValue;
            if (code && !stopped) {
              stopped = true;
              navigator.vibrate?.(30);
              found.current(code);
              return;
            }
          } catch {
            // Frame not ready yet.
          }
          timer = window.setTimeout(() => void tick(), 120);
        };
        void tick();
      } catch (e) {
        if (!stopped) setError(e instanceof DOMException && e.name === 'NotAllowedError' ? 'No Camera Access' : 'Camera Unavailable');
      }
    })();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      const v = video.current;
      if (v) v.srcObject = null;
    };
  }, [camera]);

  const fromPhoto = async (file: File | undefined) => {
    if (!file) return;
    try {
      const code = await readPhoto(file);
      if (code) onCode(code);
      else setError('No Barcode Found');
    } catch {
      setError('Couldn’t Read That Photo');
    }
  };

  return (
    <Popup opened={opened} onBackdropClick={onClose} className="scanner">
      <video ref={video} playsInline muted autoPlay className={`scanner-video ${live && !error ? '' : 'is-off'}`} />

      <div className="scanner-fade is-top" aria-hidden />
      <div className="scanner-fade is-bottom" aria-hidden />
      <header className="scanner-bar">
        <NavButton label="Close" onClick={onClose}>
          <Sym name="xmark" size={16.5} />
        </NavButton>
        <h1 className="ios-navbar-title">Scan Barcode</h1>
        <NavButton label="Type a barcode" onClick={() => setTyping((t) => !t)}>
          <Sym name="magnifyingglass" size={16.5} />
        </NavButton>
      </header>
      {typing && (
        <div className="scanner-search">
          <SearchField
            value={manual}
            placeholder="Barcode"
            inputMode="numeric"
            autoFocus
            onChange={(v) => setManual(v.replace(/\D/g, ''))}
            onSubmit={() => manual.length >= 8 && onCode(manual)}
            onCancel={() => setTyping(false)}
          />
        </div>
      )}

      {/* The viewfinder while the camera is running; otherwise the message, centered. */}
      {live && !error && <div className="scanner-frame" aria-hidden />}
      {error && <div className="scanner-message">{error}</div>}

      <label className="scanner-shutter" aria-label="Read a photo instead">
        <span />
        <input
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => {
            void fromPhoto(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </label>
    </Popup>
  );
}

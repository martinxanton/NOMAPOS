import React, { useEffect, useRef, useState } from 'react';
import { BrowserMultiFormatReader, type IScannerControls } from '@zxing/browser';
import { Camera, Keyboard, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';

export function BarcodeScannerModal({
  open,
  title = 'Escanear SKU o código',
  onClose,
  onDetected,
}: {
  open: boolean;
  title?: string;
  onClose: () => void;
  onDetected: (code: string) => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const controlsRef = useRef<IScannerControls | null>(null);
  const [manualCode, setManualCode] = useState('');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraActive, setCameraActive] = useState(true);

  useEffect(() => {
    if (!open || !cameraActive) return;

    let cancelled = false;
    const reader = new BrowserMultiFormatReader();
    setCameraError(null);

    async function start() {
      try {
        if (!videoRef.current) return;
        const controls = await reader.decodeFromVideoDevice(
          undefined,
          videoRef.current,
          (result, err) => {
            if (cancelled) return;
            if (result) {
              const text = result.getText().trim();
              if (text) {
                controls.stop();
                onDetected(text);
              }
            } else if (err && err.name !== 'NotFoundException') {
              // Ignorar frames sin código detectado
            }
          }
        );
        if (cancelled) {
          controls.stop();
          return;
        }
        controlsRef.current = controls;
      } catch {
        if (!cancelled) {
          setCameraError(
            'No se pudo acceder a la cámara o no hay cámara disponible. Usa la entrada manual abajo.'
          );
        }
      }
    }

    void start();

    return () => {
      cancelled = true;
      try {
        controlsRef.current?.stop();
      } catch {
        // ignore stop errors
      }
      controlsRef.current = null;
    };
  }, [open, cameraActive, onDetected]);

  if (!open) return null;

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = manualCode.trim();
    if (!clean) return;
    onDetected(clean);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2">
            <Camera className="h-5 w-5 text-slate-700" />
            <h2 className="text-base font-semibold text-slate-900">{title}</h2>
          </div>
          <button
            type="button"
            aria-label="Cerrar escáner"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-600">Escáner por cámara (QR / EAN / Barras)</span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setCameraActive((v) => !v)}
            >
              {cameraActive ? 'Pausar cámara' : 'Activar cámara'}
            </Button>
          </div>

          {cameraActive && !cameraError ? (
            <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-950">
              <video ref={videoRef} className="aspect-video w-full object-cover" muted playsInline />
            </div>
          ) : null}

          {cameraError ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
              {cameraError}
            </div>
          ) : null}

          <form onSubmit={handleManualSubmit} className="space-y-2 border-t border-slate-100 pt-4">
            <label htmlFor="manual-scan-code" className="flex items-center gap-1.5 text-xs font-medium text-slate-700">
              <Keyboard className="h-4 w-4" />
              Alternativa manual (SKU, EAN, UPC o QR)
            </label>
            <div className="flex gap-2">
              <Input
                id="manual-scan-code"
                autoFocus
                placeholder="Ej. SKU-00001 o 7750001112223"
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
              />
              <Button type="submit">Buscar</Button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}

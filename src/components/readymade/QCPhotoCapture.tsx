"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, X } from "lucide-react";

type Props = {
  label: string;
  onCapture: (photo: string) => void;
  compact?: boolean;
  maxDimension?: number;
  disabled?: boolean;
};

export default function QCPhotoCapture({ label, onCapture, compact = false, maxDimension = 1200, disabled = false }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const requestVersion = useRef(0);
  const [active, setActive] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");

  const stopCamera = useCallback(() => {
    requestVersion.current++;
    streamRef.current?.getTracks().forEach(track => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setActive(false);
    setReady(false);
  }, []);

  useEffect(() => () => {
    requestVersion.current++;
    streamRef.current?.getTracks().forEach(track => track.stop());
    streamRef.current = null;
  }, []);
  useEffect(() => {
    if (disabled) stopCamera();
  }, [disabled, stopCamera]);

  const startCamera = async () => {
    if (disabled) return;
    setError("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("Live camera is not supported in this browser. Open the secure app in Chrome or Safari, or choose an existing photo.");
      return;
    }
    const version = ++requestVersion.current;
    setActive(true);
    setReady(false);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 960 } } });
      if (version !== requestVersion.current) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      streamRef.current?.getTracks().forEach(track => track.stop());
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) { stream.getTracks().forEach(track => track.stop()); return; }
      video.srcObject = stream;
      await video.play();
    } catch (reason) {
      if (version !== requestVersion.current) return;
      stopCamera();
      const name = reason instanceof DOMException ? reason.name : "";
      setError(name === "NotAllowedError" ? "Camera permission is blocked. Allow camera access in your browser and retry." : name === "NotFoundError" ? "No camera found. Connect a camera or use your phone." : "Camera could not start. Close other camera apps and retry.");
    }
  };

  const capture = () => {
    const video = videoRef.current;
    if (!video?.videoWidth || !video.videoHeight) return;
    const scale = Math.min(1, maxDimension / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const context = canvas.getContext("2d");
    if (!context) { setError("Could not capture this photo. Please retry."); return; }
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const photo = canvas.toDataURL("image/jpeg", 0.8);
    stopCamera();
    onCapture(photo);
  };

  return (
    <div className={`space-y-2 ${compact && active ? "w-full" : ""}`}>
      {active ? (
        <div className="space-y-2">
          <div className="relative aspect-[4/3] overflow-hidden rounded-lg bg-black">
            <video ref={videoRef} aria-label={`${label} camera preview`} autoPlay muted playsInline onLoadedData={() => setReady(true)} className="h-full w-full object-contain" />
            {!ready && <span className="absolute inset-0 grid place-items-center text-xs text-gray-400">Starting camera...</span>}
            <button type="button" aria-label={`Close ${label} camera`} title="Close camera" onClick={stopCamera} className="absolute right-2 top-2 grid h-8 w-8 place-items-center rounded-lg bg-black/80 text-white"><X size={16} /></button>
          </div>
          <button type="button" disabled={disabled || !ready} onClick={capture} aria-label={`Capture ${label} photo`} title={`Capture ${label} photo`} className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#cdfc4c] py-3 text-sm font-bold text-black disabled:opacity-40"><Camera size={18} />Capture</button>
        </div>
      ) : (
        <button type="button" disabled={disabled} onClick={() => void startCamera()} aria-label={`Take ${label} photo`} title={`Take ${label} photo`} className={compact ? "flex min-h-11 items-center gap-2 rounded-lg border border-emerald-700 px-3 py-2 text-sm font-bold text-lime-200 disabled:opacity-40" : "flex h-28 w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-[#cdfc4c]/50 bg-black text-[#cdfc4c] hover:border-[#cdfc4c] disabled:opacity-40"}><Camera size={compact ? 18 : 24} /><span className="text-sm font-bold">{compact ? "Camera" : "Take photo"}</span></button>
      )}
      {error && <div role="alert" className="space-y-2 text-xs text-rose-300"><p>{error}</p>{!compact && <button type="button" onClick={() => fileRef.current?.click()} className="flex items-center gap-2 rounded-lg border border-gray-700 px-3 py-2 text-gray-300"><Camera size={15} />Choose photo instead</button>}</div>}
      <input ref={fileRef} type="file" accept="image/*" capture="environment" aria-label={`${label} device camera`} className="hidden" onChange={async event => {
        const input = event.currentTarget;
        const file = input.files?.[0];
        if (!file) return;
        const version = ++requestVersion.current;
        try {
          const photo = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
              const image = new Image();
              image.onerror = () => reject(new Error("Could not decode camera photo"));
              image.onload = () => {
                const scale = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
                const canvas = document.createElement("canvas");
                canvas.width = Math.round(image.naturalWidth * scale);
                canvas.height = Math.round(image.naturalHeight * scale);
                const context = canvas.getContext("2d");
                if (!context) { reject(new Error("Could not process camera photo")); return; }
                try {
                  context.drawImage(image, 0, 0, canvas.width, canvas.height);
                  resolve(canvas.toDataURL("image/jpeg", 0.8));
                } catch { reject(new Error("Could not process camera photo")); }
              };
              image.src = String(reader.result);
            };
            reader.onerror = () => reject(new Error("Could not read camera photo"));
            reader.readAsDataURL(file);
          });
          if (version === requestVersion.current) { setError(""); onCapture(photo); }
        } catch { if (version === requestVersion.current) setError("Could not read camera photo. Please retry."); }
        finally { input.value = ""; }
      }} />
    </div>
  );
}
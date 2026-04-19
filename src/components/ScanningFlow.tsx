"use client";

import React, { useState, useRef, useCallback, useEffect, useMemo } from "react";
import {
  Camera,
  CheckCircle2,
  RefreshCw,
  ShieldCheck,
  AlertTriangle,
  Loader2,
  ArrowUp,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  Focus,
  ScanFace,
  ChevronRight,
} from "lucide-react";
import { SCAN_VIEWS } from "@/lib/constants";
import QuickMessageSidebar from "@/components/QuickMessageSidebar";

type QualityState = "warming_up" | "too_dark" | "too_bright" | "unstable" | "no_face" | "wrong_pose" | "ready";

type QualityReading = { state: QualityState; label: string; hint: string };

const QUALITY_COPY: Record<QualityState, Omit<QualityReading, "state">> = {
  warming_up:  { label: "Starting camera…",       hint: "Please allow camera access." },
  too_dark:    { label: "Too dark",                hint: "Move to a well-lit area." },
  too_bright:  { label: "Too bright",              hint: "Reduce glare or direct light." },
  unstable:    { label: "Hold steady",             hint: "Keep your head still inside the circle." },
  no_face:     { label: "No face detected",        hint: "Position your face inside the circle." },
  wrong_pose:  { label: "Adjust your position",    hint: "Follow the arrow — match the pose shown." },
  ready:       { label: "Perfect — capture now",   hint: "Hold still and tap the capture button." },
};

// Each view has a pose check. We use a simple brightness center-of-mass
// to detect which quadrant of the circle the face occupies. "front" only
// needs center, "left"/"right" check horizontal bias, "upper"/"lower"
// check vertical bias. This is a lightweight heuristic — production would
// use a head-pose estimator.
type PoseDir = "center" | "left" | "right" | "up" | "down";
const POSE_GUIDANCE: Record<string, { dir: PoseDir; text: string }> = {
  front: { dir: "center", text: "Look straight ahead" },
  left:  { dir: "left",   text: "Turn head to the left" },
  right: { dir: "right",  text: "Turn head to the right" },
  upper: { dir: "up",     text: "Tilt head back & open mouth wide" },
  lower: { dir: "down",   text: "Tilt chin down & open mouth wide" },
};

function playClickSound() {
  try {
    const ctx = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = 1200;
    gain.gain.value = 0.18;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.12);
    osc.stop(ctx.currentTime + 0.12);
  } catch { /* silent */ }
}

// ─── Onboarding screen ───────────────────────────────────────────────────────
function WelcomeScreen({ onStart }: { onStart: () => void }) {
  const steps = [
    { icon: <ScanFace className="h-7 w-7 text-cyan-600" />, title: "5 Quick Photos", desc: "We'll guide you through 5 angles: front, left, right, upper teeth and lower teeth." },
    { icon: <Focus className="h-7 w-7 text-cyan-600" />,    title: "Follow the Guide", desc: "A circle overlay shows where to position your face. Arrows tell you which way to move." },
    { icon: <Camera className="h-7 w-7 text-cyan-600" />,   title: "Auto Quality Check", desc: "The button enables only when lighting and pose are correct — no blurry shots." },
  ];

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-cyan-50 px-4 py-10 text-cyan-950">
      <div className="w-full max-w-md">
        <div className="flex items-center gap-2 mb-6">
          <ShieldCheck className="h-6 w-6 text-cyan-600" />
          <h1 className="text-xl font-bold tracking-tight">DentalScan AI</h1>
        </div>

        <h2 className="text-2xl font-bold">Welcome to your dental scan</h2>
        <p className="mt-2 text-sm text-cyan-700">
          This quick process captures 5 angles of your teeth so our AI can
          analyse your oral health. It takes about 2 minutes. Here&apos;s what to expect:
        </p>

        <div className="mt-6 space-y-4">
          {steps.map((s) => (
            <div key={s.title} className="flex gap-3 rounded-xl border border-cyan-200 bg-white p-4 shadow-sm">
              <div className="shrink-0 mt-0.5">{s.icon}</div>
              <div>
                <p className="text-sm font-semibold">{s.title}</p>
                <p className="mt-0.5 text-xs text-cyan-700">{s.desc}</p>
              </div>
            </div>
          ))}
        </div>

        <button
          type="button"
          onClick={onStart}
          className="mt-8 flex w-full items-center justify-center gap-2 rounded-xl bg-cyan-600 px-5 py-3 text-sm font-semibold text-white shadow-md transition hover:bg-cyan-700 active:scale-[0.98]"
        >
          Start Scanning <ChevronRight className="h-4 w-4" />
        </button>

        <p className="mt-4 text-center text-[11px] text-cyan-600">
          Your camera is only used during this scan. Images are sent securely to the clinic.
        </p>
      </div>
    </div>
  );
}

// ─── Main component ──────────────────────────────────────────────────────────
export default function ScanningFlow() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const sampleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const prevBrightnessRef = useRef<number | null>(null);
  const flashRef = useRef<HTMLDivElement>(null);

  const [started, setStarted] = useState(false);
  const [camReady, setCamReady] = useState(false);
  const [camError, setCamError] = useState<string | null>(null);
  const [capturedImages, setCapturedImages] = useState<(string | null)[]>(
    () => Array(SCAN_VIEWS.length).fill(null)
  );
  const [currentStep, setCurrentStep] = useState(0);
  const [quality, setQuality] = useState<QualityState>("warming_up");
  const [submitting, setSubmitting] = useState(false);
  const [submittedScanId, setSubmittedScanId] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const totalSteps = SCAN_VIEWS.length;
  const allCaptured = capturedImages.every(Boolean);
  const isDone = submittedScanId !== null;

  // ── Camera lifecycle (only after user taps "Start") ────────────────────────
  useEffect(() => {
    if (!started) return;
    let stream: MediaStream | null = null;
    let cancelled = false;

    async function startCamera() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          setCamReady(true);
        }
      } catch (err) {
        console.error("Camera access denied:", err);
        setCamError("Camera permission was denied. Enable camera access in your browser settings.");
      }
    }
    startCamera();
    return () => { cancelled = true; if (stream) stream.getTracks().forEach((t) => t.stop()); };
  }, [started]);

  // ── Quality + face + pose sampling (300ms) ─────────────────────────────────
  useEffect(() => {
    if (!camReady || isDone) return;

    if (!sampleCanvasRef.current) {
      sampleCanvasRef.current = document.createElement("canvas");
      sampleCanvasRef.current.width = 64;
      sampleCanvasRef.current.height = 48;
    }
    const canvas = sampleCanvasRef.current;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;

    const expectedPose = POSE_GUIDANCE[SCAN_VIEWS[currentStep].key]?.dir ?? "center";

    const interval = window.setInterval(() => {
      const video = videoRef.current;
      if (!video || video.readyState < 2) return;

      try {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const w = canvas.width;
        const h = canvas.height;

        // Compute brightness + center-of-mass + center vs edge delta.
        let totalSum = 0;
        let centerSum = 0;
        let centerPx = 0;
        let weightX = 0;
        let weightY = 0;
        let weightTotal = 0;

        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const idx = (y * w + x) * 4;
            const luma = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
            totalSum += luma;

            // Centre 40% for face detection.
            if (x >= w * 0.3 && x < w * 0.7 && y >= h * 0.3 && y < h * 0.7) {
              centerSum += luma;
              centerPx++;
            }

            // Weighted centre of brightness mass (higher brightness = skin).
            if (luma > 80) {
              weightX += x * luma;
              weightY += y * luma;
              weightTotal += luma;
            }
          }
        }

        const pixels = w * h;
        const brightness = totalSum / pixels;
        const centerBrightness = centerSum / centerPx;
        const edgeBrightness = (totalSum - centerSum) / (pixels - centerPx);

        // Face detection — moderate threshold for usability.
        const faceDelta = Math.abs(centerBrightness - edgeBrightness);
        const faceDetected = faceDelta > 10;

        // Pose detection via centre-of-mass bias.
        const comX = weightTotal > 0 ? weightX / weightTotal : w / 2;
        const comY = weightTotal > 0 ? weightY / weightTotal : h / 2;
        const normX = comX / w;   // 0..1, 0.5 = centered
        const normY = comY / h;

        // Note: video is mirrored (CSS scaleX(-1)), so left/right in the
        // frame are swapped relative to the user. We compare against the
        // *user's* perspective, so "user turns left" → their face moves to
        // screen-right in the raw feed.
        // Pose thresholds are intentionally loose — the brightness CoM
        // heuristic has limited precision, especially for left/right where
        // the face barely shifts the centroid. Just enough to nudge users.
        let poseOk = false;
        switch (expectedPose) {
          case "center": poseOk = normX > 0.30 && normX < 0.70 && normY > 0.30 && normY < 0.70; break;
          case "left":   poseOk = normX > 0.46; break; // very gentle bias
          case "right":  poseOk = normX < 0.54; break;
          case "up":     poseOk = normY < 0.50; break;
          case "down":   poseOk = normY > 0.40; break;
        }

        const prev = prevBrightnessRef.current;
        const delta = prev === null ? 0 : Math.abs(brightness - prev);
        prevBrightnessRef.current = brightness;

        let next: QualityState;
        if (brightness < 55) next = "too_dark";
        else if (brightness > 215) next = "too_bright";
        else if (!faceDetected) next = "no_face";
        else if (delta > 12) next = "unstable";
        else if (!poseOk) next = "wrong_pose";
        else next = "ready";

        setQuality((curr) => (curr === next ? curr : next));
      } catch { /* cross-origin guard */ }
    }, 300);

    return () => window.clearInterval(interval);
  }, [camReady, isDone, currentStep]);

  // ── Capture (mirror-corrected) ─────────────────────────────────────────────
  const handleCapture = useCallback(() => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;

    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // Flip horizontally so saved image matches the mirrored preview the user saw.
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, 0, 0);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.9);

    setCapturedImages((prev) => { const next = [...prev]; next[currentStep] = dataUrl; return next; });

    if (flashRef.current) {
      flashRef.current.classList.remove("ds-flash");
      void flashRef.current.offsetWidth;
      flashRef.current.classList.add("ds-flash");
    }
    if (typeof navigator !== "undefined" && "vibrate" in navigator) navigator.vibrate?.(40);
    playClickSound();

    setCurrentStep((step) => {
      const updated = [...capturedImages]; updated[currentStep] = dataUrl;
      const nextMissing = updated.findIndex((img) => !img);
      return nextMissing === -1 ? step : nextMissing;
    });
  }, [currentStep, capturedImages]);

  const handleRetake = useCallback((index: number) => {
    setCapturedImages((prev) => { const next = [...prev]; next[index] = null; return next; });
    setCurrentStep(index);
    setSubmittedScanId(null);
    setSubmitError(null);
  }, []);

  // ── Submission ─────────────────────────────────────────────────────────────
  const handleSubmitScan = useCallback(async () => {
    if (!allCaptured || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await fetch("/api/scans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ images: capturedImages.filter((img): img is string => Boolean(img)) }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error ?? "Submission failed");
      setSubmittedScanId(json.scan.id);
    } catch (err) {
      console.error("Scan submission failed:", err);
      setSubmitError(err instanceof Error ? err.message : "Unknown error");
    } finally { setSubmitting(false); }
  }, [allCaptured, submitting, capturedImages]);

  useEffect(() => {
    if (allCaptured && !submittedScanId && !submitting && !submitError) handleSubmitScan();
  }, [allCaptured, submittedScanId, submitting, submitError, handleSubmitScan]);

  // ── Derived UI ─────────────────────────────────────────────────────────────
  const qualityReading = useMemo<QualityReading>(
    () => ({ state: quality, ...QUALITY_COPY[quality] }), [quality]
  );

  const currentPose = POSE_GUIDANCE[SCAN_VIEWS[currentStep].key] ?? POSE_GUIDANCE.front;

  const ringStroke =
    quality === "ready" ? "#22c55e"       // green-500
    : quality === "wrong_pose" || quality === "unstable" || quality === "no_face" ? "#f59e0b"  // amber-500
    : quality === "warming_up" ? "#67e8f9" // cyan-300
    : "#ef4444";                           // red-500

  const chipColor =
    quality === "ready" ? "bg-green-50 text-green-700 border-green-200"
    : quality === "wrong_pose" || quality === "unstable" || quality === "no_face" ? "bg-amber-50 text-amber-700 border-amber-200"
    : quality === "warming_up" ? "bg-cyan-50 text-cyan-600 border-cyan-200"
    : "bg-red-50 text-red-700 border-red-200";

  const dotColor =
    quality === "ready" ? "bg-green-500"
    : quality === "wrong_pose" || quality === "unstable" || quality === "no_face" ? "bg-amber-500"
    : quality === "warming_up" ? "bg-cyan-400"
    : "bg-red-500";

  const canCapture = camReady && quality === "ready" && !isDone;

  function PoseArrowIcon() {
    const cls = "h-5 w-5 text-white drop-shadow";
    switch (currentPose.dir) {
      case "left":  return <ArrowLeft className={cls} />;
      case "right": return <ArrowRight className={cls} />;
      case "up":    return <ArrowUp className={cls} />;
      case "down":  return <ArrowDown className={cls} />;
      default:      return <Focus className={cls} />;
    }
  }

  // ── Render ─────────────────────────────────────────────────────────────────
  if (!started) return <WelcomeScreen onStart={() => setStarted(true)} />;

  if (isDone && submittedScanId) {
    return (
      <ResultDashboard
        scanId={submittedScanId}
        images={capturedImages.filter((i): i is string => Boolean(i))}
        onRetake={() => { setCapturedImages(Array(totalSteps).fill(null)); setCurrentStep(0); setSubmittedScanId(null); }}
      />
    );
  }

  return (
    <div className="flex min-h-screen flex-col items-center bg-cyan-50 text-cyan-950">
      {/* Header */}
      <header className="w-full border-b border-cyan-200 bg-white">
        <div className="mx-auto flex w-full max-w-3xl items-center justify-between px-4 py-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-cyan-600" aria-hidden />
            <h1 className="text-base font-semibold tracking-tight">DentalScan AI</h1>
          </div>
          <span className="text-xs font-medium text-cyan-700">
            Step {Math.min(currentStep + 1, totalSteps)} of {totalSteps}
          </span>
        </div>
        <div className="h-1 w-full bg-cyan-100">
          <div
            className="h-1 bg-cyan-600 transition-all duration-300"
            style={{ width: `${(capturedImages.filter(Boolean).length / totalSteps) * 100}%` }}
          />
        </div>
      </header>

      <main className="mx-auto w-full max-w-md px-4 py-5">
        {/* Warning banners */}
        {quality === "no_face" && (
          <div role="alert" className="mb-3 flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm font-medium text-amber-800">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            No face detected — position your face inside the circle.
          </div>
        )}
        {quality === "wrong_pose" && (
          <div role="alert" className="mb-3 flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm font-medium text-amber-800">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            Wrong pose — follow the arrow to match the required position.
          </div>
        )}

        {/* Viewport */}
        <div className="relative aspect-[3/4] w-full overflow-hidden rounded-xl border border-cyan-200 bg-slate-900 shadow-sm">
          {camError ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-slate-100">
              <AlertTriangle className="h-8 w-8 text-amber-400" />
              <p className="text-sm">{camError}</p>
            </div>
          ) : (
            <>
              {/* Mirrored video — scaleX(-1) so the user sees a natural mirror. */}
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="h-full w-full object-cover"
                style={{ transform: "scaleX(-1)" }}
                aria-label="Live camera preview (mirrored)"
              />

              {/* Circle guide overlay (SVG). */}
              <svg
                className="pointer-events-none absolute inset-0 h-full w-full"
                viewBox="0 0 300 400"
                preserveAspectRatio="xMidYMid meet"
                aria-hidden
              >
                <defs>
                  <mask id="ds-guide-mask">
                    <rect width="300" height="400" fill="white" />
                    <circle cx="150" cy="190" r="110" fill="black" />
                  </mask>
                  {/* Glow filter for the ready state. */}
                  <filter id="ds-glow">
                    <feGaussianBlur in="SourceGraphic" stdDeviation="4" result="blur" />
                    <feMerge>
                      <feMergeNode in="blur" />
                      <feMergeNode in="SourceGraphic" />
                    </feMerge>
                  </filter>
                </defs>

                {/* Dim area outside the circle. */}
                <rect width="300" height="400" fill="rgba(15,23,42,0.50)" mask="url(#ds-guide-mask)" />

                {/* Outer decorative ring — slow rotating dashes (futuristic). */}
                <circle
                  cx="150" cy="190" r="120"
                  fill="none"
                  stroke="rgba(6,182,212,0.35)"
                  strokeWidth="1"
                  strokeDasharray="12 8"
                  className="ds-ring-spin"
                />

                {/* Main guide circle — color + solid/dashed transitions. */}
                <circle
                  cx="150" cy="190" r="110"
                  fill="none"
                  stroke={ringStroke}
                  strokeWidth="3"
                  strokeDasharray={quality === "ready" ? "0" : "10 6"}
                  filter={quality === "ready" ? "url(#ds-glow)" : undefined}
                  className="transition-all duration-300"
                />

                {/* Inner subtle ring for depth. */}
                <circle
                  cx="150" cy="190" r="104"
                  fill="none"
                  stroke="rgba(255,255,255,0.15)"
                  strokeWidth="1"
                />

                {/* Scanning line sweeps (decorative, futuristic). */}
                <line x1="80" y1="190" x2="100" y2="190" stroke="rgba(255,255,255,0.3)" strokeWidth="1" />
                <line x1="200" y1="190" x2="220" y2="190" stroke="rgba(255,255,255,0.3)" strokeWidth="1" />
                <line x1="150" y1="120" x2="150" y2="100" stroke="rgba(255,255,255,0.3)" strokeWidth="1" />
                <line x1="150" y1="260" x2="150" y2="280" stroke="rgba(255,255,255,0.3)" strokeWidth="1" />

                {/* ── Detailed pose silhouettes ── */}
                {/* Front face: full head with hairline, brow, eyes, nose, closed mouth, jaw, ears, shoulders */}
                {currentPose.dir === "center" && (
                  <g stroke="rgba(255,255,255,0.5)" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" fill="none">
                    {/* Cranium outline */}
                    <path d="M150,105 C110,105 92,130 92,165" strokeDasharray="4 3" />
                    <path d="M150,105 C190,105 208,130 208,165" strokeDasharray="4 3" />
                    {/* Hairline hint */}
                    <path d="M108,135 Q130,120 150,118 Q170,120 192,135" strokeDasharray="2 4" stroke="rgba(255,255,255,0.3)" />
                    {/* Jaw & chin */}
                    <path d="M92,165 L92,200 Q95,240 120,258 Q140,270 150,272 Q160,270 180,258 Q205,240 208,200 L208,165" strokeDasharray="4 3" />
                    {/* Left ear */}
                    <path d="M92,165 Q78,168 76,185 Q78,205 86,208 Q90,208 92,200" strokeDasharray="3 3" />
                    {/* Right ear */}
                    <path d="M208,165 Q222,168 224,185 Q222,205 214,208 Q210,208 208,200" strokeDasharray="3 3" />
                    {/* Eyes — almond shapes */}
                    <path d="M118,172 Q126,166 136,172 Q126,177 118,172" stroke="rgba(255,255,255,0.4)" strokeDasharray="2 2" />
                    <path d="M164,172 Q172,166 182,172 Q172,177 164,172" stroke="rgba(255,255,255,0.4)" strokeDasharray="2 2" />
                    {/* Eyebrows */}
                    <path d="M115,164 Q127,158 139,163" stroke="rgba(255,255,255,0.3)" strokeDasharray="2 3" />
                    <path d="M161,163 Q173,158 185,164" stroke="rgba(255,255,255,0.3)" strokeDasharray="2 3" />
                    {/* Nose */}
                    <path d="M150,175 L150,198" stroke="rgba(255,255,255,0.3)" strokeDasharray="2 3" />
                    <path d="M140,202 Q145,207 150,206 Q155,207 160,202" stroke="rgba(255,255,255,0.35)" strokeDasharray="2 2" />
                    {/* Closed mouth / lips */}
                    <path d="M132,225 Q140,220 150,222 Q160,220 168,225" stroke="rgba(255,255,255,0.35)" strokeDasharray="2 2" />
                    <path d="M132,225 Q140,231 150,229 Q160,231 168,225" stroke="rgba(255,255,255,0.3)" strokeDasharray="2 2" />
                    {/* Neck + shoulders */}
                    <path d="M128,272 L128,295 Q100,300 70,310" strokeDasharray="3 4" stroke="rgba(255,255,255,0.25)" />
                    <path d="M172,272 L172,295 Q200,300 230,310" strokeDasharray="3 4" stroke="rgba(255,255,255,0.25)" />
                  </g>
                )}

                {/* Left profile: facing LEFT on screen (mirrored camera — user turns left, silhouette faces left) */}
                {currentPose.dir === "left" && (
                  <g stroke="rgba(255,255,255,0.5)" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" fill="none">
                    {/* Back of skull */}
                    <path d="M180,110 Q195,115 202,140 Q206,165 204,190" strokeDasharray="4 3" />
                    {/* Top of head to forehead */}
                    <path d="M180,110 Q145,100 120,115 L115,128" strokeDasharray="4 3" />
                    {/* Forehead → brow → nose bridge → nose tip */}
                    <path d="M115,128 L112,145 Q110,150 114,155 L108,160 Q100,170 102,180 Q104,188 112,192" strokeDasharray="4 3" />
                    {/* Upper lip → mouth → chin → jawline */}
                    <path d="M112,192 L120,198 Q124,200 122,206 Q120,212 125,218 L130,230 Q135,248 150,258" strokeDasharray="4 3" />
                    {/* Jawline back to neck */}
                    <path d="M150,258 Q175,248 192,230 Q202,215 204,190" strokeDasharray="4 3" />
                    {/* Eye (side view) */}
                    <path d="M122,150 Q116,148 112,152 Q116,155 122,153" stroke="rgba(255,255,255,0.4)" strokeDasharray="2 2" />
                    {/* Ear */}
                    <path d="M182,160 Q192,162 195,178 Q192,195 185,198 Q180,195 182,180" strokeDasharray="3 3" />
                    {/* Neck + shoulder hint */}
                    <path d="M150,258 L145,285 Q130,295 90,305" strokeDasharray="3 4" stroke="rgba(255,255,255,0.25)" />
                    <path d="M204,190 Q206,220 200,260 L195,285 Q210,295 240,305" strokeDasharray="3 4" stroke="rgba(255,255,255,0.25)" />
                  </g>
                )}

                {/* Right profile: facing RIGHT on screen (mirrored — user turns right, silhouette faces right) */}
                {currentPose.dir === "right" && (
                  <g stroke="rgba(255,255,255,0.5)" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" fill="none">
                    {/* Back of skull */}
                    <path d="M120,110 Q105,115 98,140 Q94,165 96,190" strokeDasharray="4 3" />
                    {/* Top of head to forehead */}
                    <path d="M120,110 Q155,100 180,115 L185,128" strokeDasharray="4 3" />
                    {/* Forehead → brow → nose bridge → nose tip */}
                    <path d="M185,128 L188,145 Q190,150 186,155 L192,160 Q200,170 198,180 Q196,188 188,192" strokeDasharray="4 3" />
                    {/* Upper lip → mouth → chin → jawline */}
                    <path d="M188,192 L180,198 Q176,200 178,206 Q180,212 175,218 L170,230 Q165,248 150,258" strokeDasharray="4 3" />
                    {/* Jawline back to neck */}
                    <path d="M150,258 Q125,248 108,230 Q98,215 96,190" strokeDasharray="4 3" />
                    {/* Eye (side view — small triangle) */}
                    <path d="M178,150 Q184,148 188,152 Q184,155 178,153" stroke="rgba(255,255,255,0.4)" strokeDasharray="2 2" />
                    {/* Ear */}
                    <path d="M118,160 Q108,162 105,178 Q108,195 115,198 Q120,195 118,180" strokeDasharray="3 3" />
                    {/* Neck + shoulder hint */}
                    <path d="M150,258 L155,285 Q170,295 210,305" strokeDasharray="3 4" stroke="rgba(255,255,255,0.25)" />
                    <path d="M96,190 Q94,220 100,260 L105,285 Q90,295 60,305" strokeDasharray="3 4" stroke="rgba(255,255,255,0.25)" />
                  </g>
                )}

                {/* Upper teeth: head tilted back, mouth open showing upper teeth */}
                {currentPose.dir === "up" && (
                  <g stroke="rgba(255,255,255,0.5)" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" fill="none">
                    {/* Cranium (shifted up due to tilt) */}
                    <path d="M150,95 C108,95 88,120 88,155" strokeDasharray="4 3" />
                    <path d="M150,95 C192,95 212,120 212,155" strokeDasharray="4 3" />
                    {/* Jaw & chin (stretched down — mouth is open) */}
                    <path d="M88,155 L90,185 Q94,210 110,225" strokeDasharray="4 3" />
                    <path d="M212,155 L210,185 Q206,210 190,225" strokeDasharray="4 3" />
                    {/* Eyes (slightly squished from tilt) */}
                    <path d="M118,160 Q126,155 136,160 Q126,164 118,160" stroke="rgba(255,255,255,0.35)" strokeDasharray="2 2" />
                    <path d="M164,160 Q172,155 182,160 Q172,164 164,160" stroke="rgba(255,255,255,0.35)" strokeDasharray="2 2" />
                    {/* Nose — foreshortened from below */}
                    <path d="M143,180 Q150,175 157,180" stroke="rgba(255,255,255,0.35)" strokeDasharray="2 2" />
                    <circle cx="146" cy="182" r="3" stroke="rgba(255,255,255,0.3)" strokeDasharray="2 2" />
                    <circle cx="154" cy="182" r="3" stroke="rgba(255,255,255,0.3)" strokeDasharray="2 2" />
                    {/* Open mouth — wide oval with upper teeth row */}
                    <ellipse cx="150" cy="215" rx="30" ry="18" stroke="rgba(255,255,255,0.55)" strokeWidth="1.5" strokeDasharray="0" />
                    {/* Upper teeth line inside mouth */}
                    <path d="M125,210 Q137,205 150,207 Q163,205 175,210" stroke="rgba(255,255,255,0.45)" strokeWidth="1" />
                    {/* Individual tooth separators */}
                    <line x1="135" y1="206" x2="135" y2="212" stroke="rgba(255,255,255,0.3)" strokeWidth="0.8" />
                    <line x1="143" y1="205" x2="143" y2="211" stroke="rgba(255,255,255,0.3)" strokeWidth="0.8" />
                    <line x1="150" y1="205" x2="150" y2="211" stroke="rgba(255,255,255,0.3)" strokeWidth="0.8" />
                    <line x1="157" y1="205" x2="157" y2="211" stroke="rgba(255,255,255,0.3)" strokeWidth="0.8" />
                    <line x1="165" y1="206" x2="165" y2="212" stroke="rgba(255,255,255,0.3)" strokeWidth="0.8" />
                    <text x="150" y="255" textAnchor="middle" fill="rgba(255,255,255,0.5)" fontSize="10" fontWeight="500">open wide ↑</text>
                    {/* Chin below mouth */}
                    <path d="M110,225 Q130,260 150,265 Q170,260 190,225" strokeDasharray="4 3" />
                    {/* Neck */}
                    <path d="M125,265 L122,295 Q100,302 70,312" strokeDasharray="3 4" stroke="rgba(255,255,255,0.25)" />
                    <path d="M175,265 L178,295 Q200,302 230,312" strokeDasharray="3 4" stroke="rgba(255,255,255,0.25)" />
                  </g>
                )}

                {/* Lower teeth: head tilted down, mouth open showing lower teeth */}
                {currentPose.dir === "down" && (
                  <g stroke="rgba(255,255,255,0.5)" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" fill="none">
                    {/* Cranium (shifted down) */}
                    <path d="M150,120 C108,120 88,148 88,180" strokeDasharray="4 3" />
                    <path d="M150,120 C192,120 212,148 212,180" strokeDasharray="4 3" />
                    {/* Top of head / hair */}
                    <path d="M105,140 Q130,118 150,115 Q170,118 195,140" strokeDasharray="2 4" stroke="rgba(255,255,255,0.3)" />
                    {/* Jaw sides */}
                    <path d="M88,180 L90,205 Q94,225 110,238" strokeDasharray="4 3" />
                    <path d="M212,180 L210,205 Q206,225 190,238" strokeDasharray="4 3" />
                    {/* Eyes (more visible top of brow, looking down) */}
                    <path d="M115,178 Q127,172 139,178" stroke="rgba(255,255,255,0.3)" strokeDasharray="2 3" />
                    <path d="M161,178 Q173,172 185,178" stroke="rgba(255,255,255,0.3)" strokeDasharray="2 3" />
                    {/* Nose */}
                    <path d="M150,185 L150,205" stroke="rgba(255,255,255,0.3)" strokeDasharray="2 3" />
                    <path d="M142,208 Q150,213 158,208" stroke="rgba(255,255,255,0.35)" strokeDasharray="2 2" />
                    {/* Open mouth — wide oval with lower teeth row */}
                    <ellipse cx="150" cy="232" rx="30" ry="18" stroke="rgba(255,255,255,0.55)" strokeWidth="1.5" strokeDasharray="0" />
                    {/* Lower teeth line inside mouth */}
                    <path d="M125,238 Q137,243 150,241 Q163,243 175,238" stroke="rgba(255,255,255,0.45)" strokeWidth="1" />
                    {/* Individual tooth separators */}
                    <line x1="135" y1="237" x2="135" y2="243" stroke="rgba(255,255,255,0.3)" strokeWidth="0.8" />
                    <line x1="143" y1="238" x2="143" y2="244" stroke="rgba(255,255,255,0.3)" strokeWidth="0.8" />
                    <line x1="150" y1="238" x2="150" y2="244" stroke="rgba(255,255,255,0.3)" strokeWidth="0.8" />
                    <line x1="157" y1="238" x2="157" y2="244" stroke="rgba(255,255,255,0.3)" strokeWidth="0.8" />
                    <line x1="165" y1="237" x2="165" y2="243" stroke="rgba(255,255,255,0.3)" strokeWidth="0.8" />
                    <text x="150" y="272" textAnchor="middle" fill="rgba(255,255,255,0.5)" fontSize="10" fontWeight="500">open wide ↓</text>
                    {/* Chin below mouth */}
                    <path d="M110,238 Q130,275 150,280 Q170,275 190,238" strokeDasharray="4 3" />
                    {/* Neck */}
                    <path d="M125,280 L122,310 Q100,315 70,325" strokeDasharray="3 4" stroke="rgba(255,255,255,0.25)" />
                    <path d="M175,280 L178,310 Q200,315 230,325" strokeDasharray="3 4" stroke="rgba(255,255,255,0.25)" />
                  </g>
                )}

                {/* Pose direction arrow. */}
                {currentPose.dir === "up" && (
                  <polygon points="150,80 140,95 160,95" fill="rgba(255,255,255,0.7)" />
                )}
                {currentPose.dir === "down" && (
                  <polygon points="150,300 140,285 160,285" fill="rgba(255,255,255,0.7)" />
                )}
                {currentPose.dir === "left" && (
                  <polygon points="45,190 60,180 60,200" fill="rgba(255,255,255,0.7)" />
                )}
                {currentPose.dir === "right" && (
                  <polygon points="255,190 240,180 240,200" fill="rgba(255,255,255,0.7)" />
                )}

                {/* Ready state: pulsing outer glow ring. */}
                {quality === "ready" && (
                  <circle
                    cx="150" cy="190" r="115"
                    fill="none"
                    stroke="#22c55e"
                    strokeWidth="2"
                    className="ds-pulse-glow"
                  />
                )}
              </svg>

              {/* Pose badge (top-right). */}
              <div className="absolute right-3 top-12 flex items-center gap-1.5 rounded-full bg-black/50 px-2.5 py-1 text-white backdrop-blur">
                <PoseArrowIcon />
                <span className="text-[11px] font-medium">{currentPose.text}</span>
              </div>

              {/* Quality chip (top-center). */}
              <div className="absolute left-1/2 top-3 -translate-x-1/2">
                <span
                  role="status"
                  aria-live="polite"
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium shadow-sm backdrop-blur ${chipColor}`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${dotColor}`} />
                  {qualityReading.label}
                </span>
              </div>

              {/* Instruction bar (bottom). */}
              <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-slate-900/90 via-slate-900/60 to-transparent p-4 text-center text-white">
                <p className="text-sm font-semibold">{SCAN_VIEWS[currentStep].label}</p>
                <p className="mt-0.5 text-xs text-slate-200">{SCAN_VIEWS[currentStep].instruction}</p>
                <p className="mt-1 text-[11px] text-slate-300">{qualityReading.hint}</p>
              </div>

              {/* Capture flash overlay. */}
              <div ref={flashRef} aria-hidden className="pointer-events-none absolute inset-0 bg-white opacity-0" />
            </>
          )}
        </div>

        {/* Capture button. */}
        <div className="mt-5 flex items-center justify-center gap-4">
          <button
            type="button"
            onClick={handleCapture}
            disabled={!canCapture}
            aria-label={canCapture ? `Capture ${SCAN_VIEWS[currentStep].label}` : "Adjust your position to enable capture"}
            className={`flex h-16 w-16 items-center justify-center rounded-full border-4 shadow-md transition-transform active:scale-95 ${
              canCapture ? "border-cyan-600 bg-white hover:bg-cyan-50" : "cursor-not-allowed border-slate-300 bg-slate-100"
            }`}
          >
            <Camera className={`h-6 w-6 ${canCapture ? "text-cyan-600" : "text-slate-400"}`} />
          </button>
        </div>

        {submitting && (
          <div className="mt-4 flex items-center justify-center gap-2 text-sm text-cyan-700">
            <Loader2 className="h-4 w-4 animate-spin" /> Uploading scan & notifying clinic…
          </div>
        )}
        {submitError && (
          <div className="mt-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            {submitError}{" "}
            <button className="underline underline-offset-2" onClick={handleSubmitScan} type="button">Retry</button>
          </div>
        )}

        {/* Thumbnails — tap to retake. */}
        <div className="mt-6">
          <p className="mb-2 text-xs font-medium uppercase tracking-wide text-cyan-700">Captured angles — tap to retake</p>
          <div className="grid grid-cols-5 gap-2">
            {SCAN_VIEWS.map((v, i) => {
              const img = capturedImages[i];
              const isActive = i === currentStep;
              return (
                <button
                  key={v.key}
                  type="button"
                  onClick={() => { if (img) handleRetake(i); else setCurrentStep(i); }}
                  aria-label={`${v.label}${img ? " — retake" : ""}`}
                  className={`relative aspect-[3/4] overflow-hidden rounded-md border-2 transition ${
                    isActive ? "border-cyan-600 ring-2 ring-cyan-200" : img ? "border-green-500" : "border-cyan-200 bg-white"
                  }`}
                >
                  {img ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={img} alt={v.label} className="h-full w-full object-cover" />
                  ) : (
                    <span className="flex h-full w-full items-center justify-center text-[10px] font-medium text-cyan-600">{v.label}</span>
                  )}
                  {img && (
                    <span className="absolute right-1 top-1 rounded-full bg-white/90 p-0.5">
                      <RefreshCw className="h-3 w-3 text-slate-700" />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </main>
    </div>
  );
}

// ─── Result Dashboard ────────────────────────────────────────────────────────

function ResultDashboard(props: { scanId: string; images: string[]; onRetake: () => void }) {
  const { scanId, images, onRetake } = props;

  return (
    <div className="min-h-screen bg-cyan-50 text-cyan-950">
      <header className="w-full border-b border-cyan-200 bg-white">
        <div className="mx-auto flex w-full max-w-5xl items-center justify-between px-4 py-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-cyan-600" aria-hidden />
            <h1 className="text-base font-semibold tracking-tight">DentalScan AI</h1>
          </div>
          <span className="inline-flex items-center gap-1 rounded-full border border-green-200 bg-green-50 px-3 py-1 text-xs font-medium text-green-700">
            <CheckCircle2 className="h-3.5 w-3.5" /> Scan submitted
          </span>
        </div>
      </header>

      <div className="mx-auto grid w-full max-w-5xl grid-cols-1 gap-6 px-4 py-6 lg:grid-cols-[1fr_360px]">
        <section>
          <div className="rounded-xl border border-cyan-200 bg-white p-5 shadow-sm">
            <h2 className="text-lg font-semibold">Scan complete</h2>
            <p className="mt-1 text-sm text-cyan-700">
              Your scan has been submitted successfully.
              The clinic has been notified and will review your images shortly.
            </p>

            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
              {images.map((src, i) => (
                <div key={i} className="relative">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={src}
                    alt={SCAN_VIEWS[i]?.label ?? `Capture ${i + 1}`}
                    className="aspect-[3/4] w-full rounded-md border border-cyan-200 object-cover"
                  />
                  <span className="absolute bottom-1 left-1 rounded bg-black/60 px-1.5 py-0.5 text-[9px] font-medium text-white">
                    {SCAN_VIEWS[i]?.label ?? `#${i + 1}`}
                  </span>
                </div>
              ))}
            </div>

            <button
              type="button"
              onClick={onRetake}
              className="mt-5 inline-flex items-center gap-1.5 rounded-md border border-cyan-300 bg-white px-3 py-1.5 text-sm font-medium text-cyan-800 hover:bg-cyan-50"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Start a new scan
            </button>
          </div>
        </section>

        <aside>
          <QuickMessageSidebar scanId={scanId} />
        </aside>
      </div>
    </div>
  );
}


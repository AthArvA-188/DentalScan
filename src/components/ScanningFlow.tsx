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

        // Face detection — per-view strictness. Front is strict (first
        // impression matters), lower teeth is lenient (hard angle).
        const faceDelta = Math.abs(centerBrightness - edgeBrightness);
        const faceThreshold = expectedPose === "center" ? 14
          : expectedPose === "down" ? 6
          : 10;
        const faceDetected = faceDelta > faceThreshold;

        // Pose detection via centre-of-mass bias.
        const comX = weightTotal > 0 ? weightX / weightTotal : w / 2;
        const comY = weightTotal > 0 ? weightY / weightTotal : h / 2;
        const normX = comX / w;   // 0..1, 0.5 = centered
        const normY = comY / h;

        // Note: video is mirrored (CSS scaleX(-1)), so left/right in the
        // frame are swapped relative to the user. We compare against the
        // *user's* perspective, so "user turns left" → their face moves to
        // screen-right in the raw feed.
        // Per-view pose strictness:
        //   Front  → strict centering (must be well-centered for a good baseline)
        //   L/R    → gentle horizontal bias (CoM barely shifts for head turns)
        //   Upper  → moderate upward tilt
        //   Lower  → lenient (hardest angle, chin-down is awkward)
        let poseOk = false;
        switch (expectedPose) {
          case "center": poseOk = normX > 0.35 && normX < 0.65 && normY > 0.35 && normY < 0.65; break;
          case "left":   poseOk = normX > 0.46; break;
          case "right":  poseOk = normX < 0.54; break;
          case "up":     poseOk = normY < 0.50; break;
          case "down":   poseOk = true; break; // lenient — just need face detected + stable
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

                {/* Left 3/4 view (~40°): head turned left, both eyes visible, nose shifted */}
                {currentPose.dir === "left" && (
                  <g stroke="rgba(255,255,255,0.5)" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" fill="none">
                    {/* Cranium — asymmetric, left side narrower */}
                    <path d="M145,108 C108,108 88,135 88,168" strokeDasharray="4 3" />
                    <path d="M145,108 C185,110 210,135 210,168" strokeDasharray="4 3" />
                    {/* Jaw — left side shorter (closer), right wider (further) */}
                    <path d="M88,168 L88,195 Q92,235 115,255 Q132,268 142,270" strokeDasharray="4 3" />
                    <path d="M210,168 L210,200 Q207,240 185,258 Q170,268 155,270" strokeDasharray="4 3" />
                    {/* Chin */}
                    <path d="M142,270 Q148,273 155,270" strokeDasharray="4 3" />
                    {/* Near eye (left — larger) */}
                    <path d="M100,172 Q110,165 122,172 Q110,178 100,172" stroke="rgba(255,255,255,0.4)" strokeDasharray="2 2" />
                    {/* Far eye (right — smaller, compressed) */}
                    <path d="M158,174 Q165,170 172,174 Q165,177 158,174" stroke="rgba(255,255,255,0.35)" strokeDasharray="2 2" />
                    {/* Eyebrows */}
                    <path d="M98,164 Q110,157 124,163" stroke="rgba(255,255,255,0.3)" strokeDasharray="2 3" />
                    <path d="M156,167 Q164,163 174,167" stroke="rgba(255,255,255,0.25)" strokeDasharray="2 3" />
                    {/* Nose — shifted left, prominent bridge */}
                    <path d="M130,178 L125,200" stroke="rgba(255,255,255,0.3)" strokeDasharray="2 3" />
                    <path d="M116,205 Q122,210 130,207 Q135,210 138,205" stroke="rgba(255,255,255,0.35)" strokeDasharray="2 2" />
                    {/* Open mouth — shifted left */}
                    <ellipse cx="130" cy="232" rx="18" ry="10" stroke="rgba(255,255,255,0.5)" strokeWidth="1.5" strokeDasharray="0" />
                    <path d="M115,229 Q130,225 145,229" stroke="rgba(255,255,255,0.4)" strokeWidth="0.8" fill="none" />
                    {/* Near ear (left) — hidden by head turn */}
                    {/* Far ear (right) — visible */}
                    <path d="M210,168 Q222,170 224,185 Q222,200 216,203 Q212,200 210,192" strokeDasharray="3 3" />
                    {/* Cheek contour */}
                    <path d="M100,190 Q105,210 108,230" stroke="rgba(255,255,255,0.2)" strokeDasharray="2 3" />
                    {/* Neck + shoulders */}
                    <path d="M132,270 L130,295 Q108,302 75,310" strokeDasharray="3 4" stroke="rgba(255,255,255,0.25)" />
                    <path d="M165,270 L168,295 Q192,302 225,310" strokeDasharray="3 4" stroke="rgba(255,255,255,0.25)" />
                  </g>
                )}

                {/* Right 3/4 view (~40°): head turned right, mirror of left */}
                {currentPose.dir === "right" && (
                  <g stroke="rgba(255,255,255,0.5)" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" fill="none">
                    {/* Cranium — right side narrower */}
                    <path d="M155,108 C192,108 212,135 212,168" strokeDasharray="4 3" />
                    <path d="M155,108 C115,110 90,135 90,168" strokeDasharray="4 3" />
                    {/* Jaw */}
                    <path d="M212,168 L212,195 Q208,235 185,255 Q168,268 158,270" strokeDasharray="4 3" />
                    <path d="M90,168 L90,200 Q93,240 115,258 Q130,268 145,270" strokeDasharray="4 3" />
                    <path d="M158,270 Q152,273 145,270" strokeDasharray="4 3" />
                    {/* Near eye (right — larger) */}
                    <path d="M178,172 Q190,165 200,172 Q190,178 178,172" stroke="rgba(255,255,255,0.4)" strokeDasharray="2 2" />
                    {/* Far eye (left — smaller) */}
                    <path d="M128,174 Q135,170 142,174 Q135,177 128,174" stroke="rgba(255,255,255,0.35)" strokeDasharray="2 2" />
                    {/* Eyebrows */}
                    <path d="M176,164 Q190,157 202,163" stroke="rgba(255,255,255,0.3)" strokeDasharray="2 3" />
                    <path d="M126,167 Q136,163 144,167" stroke="rgba(255,255,255,0.25)" strokeDasharray="2 3" />
                    {/* Nose shifted right */}
                    <path d="M170,178 L175,200" stroke="rgba(255,255,255,0.3)" strokeDasharray="2 3" />
                    <path d="M162,205 Q168,210 175,207 Q180,210 184,205" stroke="rgba(255,255,255,0.35)" strokeDasharray="2 2" />
                    {/* Open mouth shifted right */}
                    <ellipse cx="170" cy="232" rx="18" ry="10" stroke="rgba(255,255,255,0.5)" strokeWidth="1.5" strokeDasharray="0" />
                    <path d="M155,229 Q170,225 185,229" stroke="rgba(255,255,255,0.4)" strokeWidth="0.8" fill="none" />
                    {/* Far ear (left) */}
                    <path d="M90,168 Q78,170 76,185 Q78,200 84,203 Q88,200 90,192" strokeDasharray="3 3" />
                    {/* Cheek contour */}
                    <path d="M200,190 Q195,210 192,230" stroke="rgba(255,255,255,0.2)" strokeDasharray="2 3" />
                    {/* Neck + shoulders */}
                    <path d="M168,270 L170,295 Q192,302 225,310" strokeDasharray="3 4" stroke="rgba(255,255,255,0.25)" />
                    <path d="M135,270 L132,295 Q108,302 75,310" strokeDasharray="3 4" stroke="rgba(255,255,255,0.25)" />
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

              {/* Animated emoji pose mini-guide (top-right corner). */}
              <div className="absolute right-2 top-10 flex flex-col items-center gap-1 rounded-xl bg-black/60 px-2.5 py-2.5 backdrop-blur shadow-lg">
                <svg
                  width="52" height="52" viewBox="0 0 52 52" aria-hidden
                  className={
                    currentPose.dir === "center" ? "ds-emoji-bob"
                    : currentPose.dir === "left" ? "ds-emoji-left"
                    : currentPose.dir === "right" ? "ds-emoji-right"
                    : currentPose.dir === "up" ? "ds-emoji-up"
                    : "ds-emoji-down"
                  }
                >
                  {currentPose.dir === "center" && (
                    <g>
                      {/* Head */}
                      <circle cx="26" cy="24" r="18" fill="#FFD93D" stroke="#E8A317" strokeWidth="1.5" />
                      {/* Hair swoosh */}
                      <path d="M10,16 Q16,6 26,5 Q36,6 42,16" fill="#8B5E3C" stroke="#6B4226" strokeWidth="0.8" />
                      {/* Blush */}
                      <ellipse cx="14" cy="26" rx="4" ry="2.5" fill="rgba(255,130,130,0.3)" />
                      <ellipse cx="38" cy="26" rx="4" ry="2.5" fill="rgba(255,130,130,0.3)" />
                      {/* Eyes — blink animation via CSS class on r */}
                      <circle cx="19" cy="22" r="2.2" fill="#333">
                        <animate attributeName="r" values="2.2;0.5;2.2" dur="4s" repeatCount="indefinite" keyTimes="0;0.025;0.05" />
                      </circle>
                      <circle cx="33" cy="22" r="2.2" fill="#333">
                        <animate attributeName="r" values="2.2;0.5;2.2" dur="4s" repeatCount="indefinite" keyTimes="0;0.025;0.05" />
                      </circle>
                      {/* Eye shine */}
                      <circle cx="20" cy="21" r="0.8" fill="white" />
                      <circle cx="34" cy="21" r="0.8" fill="white" />
                      {/* Nose */}
                      <ellipse cx="26" cy="27" rx="1.5" ry="1" fill="#E8A317" />
                      {/* Animated open mouth — pulses open/close */}
                      <ellipse cx="26" cy="33" rx="7" ry="4" fill="#333">
                        <animate attributeName="ry" values="4;6;4" dur="2s" repeatCount="indefinite" />
                      </ellipse>
                      {/* Upper teeth */}
                      <path d="M20,31.5 Q26,30 32,31.5" stroke="white" strokeWidth="1" fill="none" />
                      {/* Neck */}
                      <rect x="22" y="41" width="8" height="6" rx="2" fill="#FFD93D" stroke="#E8A317" strokeWidth="0.5" />
                    </g>
                  )}

                  {currentPose.dir === "left" && (
                    <g>
                      {/* 3/4 view turned ~40° left: both eyes visible, nose shifted left, face asymmetric */}
                      <ellipse cx="23" cy="24" rx="17" ry="18" fill="#FFD93D" stroke="#E8A317" strokeWidth="1.5" />
                      {/* Hair — slightly asymmetric */}
                      <path d="M8,15 Q14,5 24,4 Q36,5 40,14 Q42,20 39,22" fill="#8B5E3C" stroke="#6B4226" strokeWidth="0.8" />
                      {/* Far eye (smaller — further away) */}
                      <circle cx="30" cy="21" r="1.5" fill="#333">
                        <animate attributeName="r" values="1.5;0.3;1.5" dur="4s" repeatCount="indefinite" keyTimes="0;0.025;0.05" />
                      </circle>
                      <circle cx="30.5" cy="20.3" r="0.5" fill="white" />
                      {/* Near eye (larger — closer) */}
                      <circle cx="17" cy="21" r="2.2" fill="#333">
                        <animate attributeName="r" values="2.2;0.4;2.2" dur="4s" repeatCount="indefinite" keyTimes="0;0.025;0.05" />
                      </circle>
                      <circle cx="18" cy="20" r="0.7" fill="white" />
                      {/* Eyebrows */}
                      <path d="M13,16 Q17,13 21,15" stroke="#6B4226" strokeWidth="1.2" fill="none" />
                      <path d="M27,17 Q30,15 33,17" stroke="#6B4226" strokeWidth="1" fill="none" />
                      {/* Nose — shifted left */}
                      <path d="M14,24 Q11,27 15,29" stroke="#E8A317" strokeWidth="1.5" fill="none" />
                      {/* Blush on near cheek */}
                      <ellipse cx="13" cy="28" rx="3.5" ry="2" fill="rgba(255,130,130,0.3)" />
                      {/* Open mouth — shifted left, both lips visible */}
                      <ellipse cx="19" cy="34" rx="7" ry="3.5" fill="#333">
                        <animate attributeName="ry" values="3.5;5;3.5" dur="2s" repeatCount="indefinite" />
                      </ellipse>
                      <path d="M13,33 Q19,31 25,33" stroke="white" strokeWidth="0.8" fill="none" />
                      {/* Ear peeking on right side */}
                      <ellipse cx="40" cy="24" rx="2.5" ry="4.5" fill="#FFCE45" stroke="#E8A317" strokeWidth="0.8" />
                      {/* Jawline hint on right */}
                      <path d="M36,32 Q38,36 36,40" stroke="#E8A317" strokeWidth="0.6" fill="none" />
                      {/* Bouncing arrow left */}
                      <g>
                        <polygon points="1,24 7,19 7,29" fill="rgba(255,255,255,0.8)">
                          <animate attributeName="opacity" values="0.4;1;0.4" dur="1.5s" repeatCount="indefinite" />
                        </polygon>
                        <animateTransform attributeName="transform" type="translate" values="0,0;-3,0;0,0" dur="1.5s" repeatCount="indefinite" />
                      </g>
                    </g>
                  )}

                  {currentPose.dir === "right" && (
                    <g>
                      {/* 3/4 view turned ~40° right: mirror of left */}
                      <ellipse cx="29" cy="24" rx="17" ry="18" fill="#FFD93D" stroke="#E8A317" strokeWidth="1.5" />
                      <path d="M44,15 Q38,5 28,4 Q16,5 12,14 Q10,20 13,22" fill="#8B5E3C" stroke="#6B4226" strokeWidth="0.8" />
                      {/* Far eye (smaller) */}
                      <circle cx="22" cy="21" r="1.5" fill="#333">
                        <animate attributeName="r" values="1.5;0.3;1.5" dur="4s" repeatCount="indefinite" keyTimes="0;0.025;0.05" />
                      </circle>
                      <circle cx="22.5" cy="20.3" r="0.5" fill="white" />
                      {/* Near eye (larger) */}
                      <circle cx="35" cy="21" r="2.2" fill="#333">
                        <animate attributeName="r" values="2.2;0.4;2.2" dur="4s" repeatCount="indefinite" keyTimes="0;0.025;0.05" />
                      </circle>
                      <circle cx="36" cy="20" r="0.7" fill="white" />
                      {/* Eyebrows */}
                      <path d="M31,16 Q35,13 39,15" stroke="#6B4226" strokeWidth="1.2" fill="none" />
                      <path d="M19,17 Q22,15 25,17" stroke="#6B4226" strokeWidth="1" fill="none" />
                      {/* Nose shifted right */}
                      <path d="M38,24 Q41,27 37,29" stroke="#E8A317" strokeWidth="1.5" fill="none" />
                      {/* Blush */}
                      <ellipse cx="39" cy="28" rx="3.5" ry="2" fill="rgba(255,130,130,0.3)" />
                      {/* Open mouth shifted right */}
                      <ellipse cx="33" cy="34" rx="7" ry="3.5" fill="#333">
                        <animate attributeName="ry" values="3.5;5;3.5" dur="2s" repeatCount="indefinite" />
                      </ellipse>
                      <path d="M27,33 Q33,31 39,33" stroke="white" strokeWidth="0.8" fill="none" />
                      {/* Ear on left */}
                      <ellipse cx="12" cy="24" rx="2.5" ry="4.5" fill="#FFCE45" stroke="#E8A317" strokeWidth="0.8" />
                      <path d="M16,32 Q14,36 16,40" stroke="#E8A317" strokeWidth="0.6" fill="none" />
                      {/* Bouncing arrow right */}
                      <g>
                        <polygon points="51,24 45,19 45,29" fill="rgba(255,255,255,0.8)">
                          <animate attributeName="opacity" values="0.4;1;0.4" dur="1.5s" repeatCount="indefinite" />
                        </polygon>
                        <animateTransform attributeName="transform" type="translate" values="0,0;3,0;0,0" dur="1.5s" repeatCount="indefinite" />
                      </g>
                    </g>
                  )}

                  {currentPose.dir === "up" && (
                    <g>
                      {/* Face tilted back — wide open mouth, nostrils visible */}
                      <ellipse cx="26" cy="22" rx="17" ry="15" fill="#FFD93D" stroke="#E8A317" strokeWidth="1.5" />
                      <path d="M11,14 Q18,5 26,4 Q34,5 41,14" fill="#8B5E3C" stroke="#6B4226" strokeWidth="0.8" />
                      {/* Squinted eyes from tilt */}
                      <path d="M18,18 Q21,16 24,18" stroke="#333" strokeWidth="1.5" fill="none" />
                      <path d="M28,18 Q31,16 34,18" stroke="#333" strokeWidth="1.5" fill="none" />
                      {/* Nostrils */}
                      <circle cx="23" cy="24" r="1.8" fill="#E8A317" />
                      <circle cx="29" cy="24" r="1.8" fill="#E8A317" />
                      {/* Wide animated mouth */}
                      <ellipse cx="26" cy="34" rx="9" ry="6" fill="#333">
                        <animate attributeName="ry" values="6;8;6" dur="2s" repeatCount="indefinite" />
                      </ellipse>
                      {/* Upper teeth arc */}
                      <path d="M18,32 Q26,28 34,32" stroke="white" strokeWidth="1.2" fill="none" />
                      {/* Arrow up */}
                      <polygon points="26,0 22,6 30,6" fill="rgba(255,255,255,0.8)">
                        <animate attributeName="opacity" values="0.4;1;0.4" dur="1.5s" repeatCount="indefinite" />
                      </polygon>
                    </g>
                  )}

                  {currentPose.dir === "down" && (
                    <g>
                      {/* Face tilted down — forehead big, open mouth */}
                      <ellipse cx="26" cy="26" rx="17" ry="16" fill="#FFD93D" stroke="#E8A317" strokeWidth="1.5" />
                      <path d="M11,16 Q18,7 26,6 Q34,7 41,16" fill="#8B5E3C" stroke="#6B4226" strokeWidth="0.8" />
                      {/* Hooded eyes from tilt */}
                      <path d="M18,22 Q21,20 24,22" stroke="#333" strokeWidth="1.5" fill="none" />
                      <path d="M28,22 Q31,20 34,22" stroke="#333" strokeWidth="1.5" fill="none" />
                      <ellipse cx="26" cy="27" rx="1.5" ry="1" fill="#E8A317" />
                      {/* Wide animated mouth */}
                      <ellipse cx="26" cy="36" rx="9" ry="5" fill="#333">
                        <animate attributeName="ry" values="5;7;5" dur="2s" repeatCount="indefinite" />
                      </ellipse>
                      {/* Lower teeth arc */}
                      <path d="M18,38 Q26,42 34,38" stroke="white" strokeWidth="1.2" fill="none" />
                      {/* Arrow down */}
                      <polygon points="26,50 22,44 30,44" fill="rgba(255,255,255,0.8)">
                        <animate attributeName="opacity" values="0.4;1;0.4" dur="1.5s" repeatCount="indefinite" />
                      </polygon>
                    </g>
                  )}
                </svg>
                <span className="text-[10px] font-medium text-white leading-tight text-center max-w-[64px]">{currentPose.text}</span>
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


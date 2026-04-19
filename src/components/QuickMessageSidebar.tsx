"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { MessageSquare, Send, Loader2, Mic, MicOff, HelpCircle } from "lucide-react";

type Message = {
  id: string;
  threadId: string;
  content: string;
  sender: "patient" | "dentist" | string;
  createdAt: string;
};

type Thread = {
  id: string;
  patientId: string;
  clinicId: string;
  scanId: string | null;
};

// Reasons a patient might connect — shown before the first message.
const CONNECT_REASONS = [
  { key: "question",    label: "I have a question about my scan results" },
  { key: "pain",        label: "I'm experiencing pain or discomfort" },
  { key: "appointment", label: "I'd like to schedule an appointment" },
  { key: "followup",    label: "Following up on a previous visit" },
  { key: "other",       label: "Something else" },
] as const;

const SUGGESTED_QUESTIONS = [
  "What happens after the scan is reviewed?",
  "How long until a dentist looks at my results?",
  "Do I need to come in for an in-person visit?",
  "Is there anything concerning in my scan?",
  "What should I do to prepare for my appointment?",
];

// ── Speech recognition helper ────────────────────────────────────────────────
// Web Speech API types aren't in all TS libs — declare minimal shapes.
interface SpeechRecognitionResult { readonly [index: number]: { readonly transcript: string }; readonly length: number }
interface SpeechRecognitionResultList { readonly [index: number]: SpeechRecognitionResult; readonly length: number }
interface SpeechRecognitionEvent extends Event { readonly results: SpeechRecognitionResultList }
interface SpeechRecognitionLike extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  onend: (() => void) | null;
}

function getSpeechRecognition(): SpeechRecognitionLike | null {
  if (typeof window === "undefined") return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const SR = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
  if (!SR) return null;
  const recognition: SpeechRecognitionLike = new SR();
  recognition.continuous = true;       // Keep listening until user taps stop.
  recognition.interimResults = true;   // Show live partial transcription.
  recognition.lang = "en-US";
  return recognition;
}

export default function QuickMessageSidebar({ scanId }: { scanId: string }) {
  const [thread, setThread] = useState<Thread | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedReason, setSelectedReason] = useState<string | null>(null);
  const [isListening, setIsListening] = useState(false);
  const [speechSupported, setSpeechSupported] = useState(false);
  const listEndRef = useRef<HTMLDivElement>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  // Stores the draft text that existed *before* the user tapped the mic.
  // Interim results overwrite everything after this base so they don't stack.
  const baseDraftRef = useRef("");

  // Check speech API availability on mount.
  useEffect(() => {
    setSpeechSupported(!!getSpeechRecognition());
  }, []);

  const loadThread = useCallback(async () => {
    try {
      const res = await fetch(`/api/messaging?scanId=${encodeURIComponent(scanId)}`);
      if (!res.ok) throw new Error("Failed to load thread");
      const json = await res.json();
      setThread(json.thread);
      setMessages(json.messages ?? []);
      // If thread already exists, skip the reason selector.
      if (json.thread) setSelectedReason("returning");
    } catch (err) {
      console.error(err);
      setError(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setLoading(false);
    }
  }, [scanId]);

  useEffect(() => { loadThread(); }, [loadThread]);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length]);

  // ── Voice-to-text (tap to start / tap to stop) ──────────────────────────────
  const toggleListening = useCallback(() => {
    if (isListening) {
      // User taps stop — finalize.
      recognitionRef.current?.stop();
      recognitionRef.current = null;
      setIsListening(false);
      return;
    }

    const recognition = getSpeechRecognition();
    if (!recognition) return;
    recognitionRef.current = recognition;

    // Snapshot whatever text is already in the textarea so we never lose it.
    baseDraftRef.current = draft;

    recognition.onresult = (event) => {
      // Build transcript from all results: final chunks are committed,
      // the last (possibly interim) chunk is live-updating.
      let finalised = "";
      let interim = "";
      for (let i = 0; i < event.results.length; i++) {
        const result = event.results[i];
        const text = result[0].transcript;
        // result.isFinal may not exist on the interface but it does at runtime.
        if ((result as unknown as { isFinal: boolean }).isFinal) {
          finalised += text;
        } else {
          interim += text;
        }
      }
      const spoken = (finalised + interim).trim();
      const base = baseDraftRef.current.trim();
      // Replace the draft with base + spoken so interims overwrite each other.
      setDraft(base ? `${base} ${spoken}` : spoken);
    };

    recognition.onerror = () => {
      recognitionRef.current = null;
      setIsListening(false);
    };

    // With continuous=true the browser won't auto-stop. If the OS kills it
    // (e.g. tab switch), onend still fires so we clean up state.
    recognition.onend = () => {
      recognitionRef.current = null;
      setIsListening(false);
    };

    recognition.start();
    setIsListening(true);
  }, [isListening, draft]);

  // Cleanup recognition on unmount.
  useEffect(() => {
    return () => { recognitionRef.current?.stop(); };
  }, []);

  // ── Send message ───────────────────────────────────────────────────────────
  const handleSend = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const content = draft.trim();
      if (!content || sending) return;

      // If this is the first message and we have a reason, prepend it.
      const prefix = selectedReason && selectedReason !== "returning" && messages.length === 0
        ? `[Reason: ${CONNECT_REASONS.find((r) => r.key === selectedReason)?.label ?? selectedReason}]\n\n`
        : "";

      setSending(true);
      setError(null);
      try {
        const res = await fetch("/api/messaging", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            content: prefix + content,
            sender: "patient",
            scanId,
            ...(thread ? { threadId: thread.id } : {}),
          }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error ?? "Send failed");
        setThread(json.thread);
        setMessages((prev) => [...prev, json.message]);
        setDraft("");
      } catch (err) {
        console.error(err);
        setError(err instanceof Error ? err.message : "Unknown error");
      } finally {
        setSending(false);
      }
    },
    [draft, sending, scanId, thread, selectedReason, messages.length]
  );

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div className="flex h-full min-h-[480px] flex-col rounded-xl border border-cyan-200 bg-white shadow-sm">
      <header className="flex items-center gap-2 border-b border-cyan-200 px-4 py-3">
        <MessageSquare className="h-4 w-4 text-cyan-600" aria-hidden />
        <h3 className="text-sm font-semibold text-cyan-900">Message the clinic</h3>
      </header>

      <div className="flex-1 overflow-y-auto px-4 py-3">
        {loading ? (
          <div className="flex h-full items-center justify-center text-cyan-500">
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        ) : !selectedReason ? (
          /* ── Reason selector (shown once, before first interaction) ─────── */
          <div className="space-y-3 py-3">
            <div className="flex items-center gap-2 text-cyan-800">
              <HelpCircle className="h-4 w-4 shrink-0" />
              <p className="text-sm font-medium">Why would you like to connect?</p>
            </div>
            <p className="text-xs text-cyan-600">
              This helps the clinic prioritize and prepare for your message.
            </p>
            <div className="flex flex-col gap-2">
              {CONNECT_REASONS.map((r) => (
                <button
                  key={r.key}
                  type="button"
                  onClick={() => setSelectedReason(r.key)}
                  className="rounded-lg border border-cyan-200 bg-cyan-50 px-3 py-2.5 text-left text-sm text-cyan-800 transition hover:border-cyan-400 hover:bg-cyan-100"
                >
                  {r.label}
                </button>
              ))}
            </div>
          </div>
        ) : messages.length === 0 ? (
          /* ── Suggested questions (after reason, before first message) ───── */
          <div className="space-y-4 py-4">
            <p className="text-center text-sm text-cyan-700">
              Great — tap a question below or type your own:
            </p>
            <div className="flex flex-col gap-2">
              {SUGGESTED_QUESTIONS.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => setDraft(q)}
                  className="rounded-lg border border-cyan-200 bg-cyan-50 px-3 py-2 text-left text-sm text-cyan-800 transition hover:border-cyan-400 hover:bg-cyan-100"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        ) : (
          /* ── Message thread ─────────────────────────────────────────────── */
          <ul className="flex flex-col gap-2">
            {messages.map((m) => {
              const mine = m.sender === "patient";
              return (
                <li key={m.id} className={`flex ${mine ? "justify-end" : "justify-start"}`}>
                  <div
                    className={`max-w-[85%] rounded-lg px-3 py-2 text-sm ${
                      mine ? "bg-cyan-600 text-white" : "bg-slate-100 text-slate-900"
                    }`}
                  >
                    <p className="whitespace-pre-wrap break-words">{m.content}</p>
                    <p className={`mt-0.5 text-[10px] ${mine ? "text-cyan-100" : "text-slate-500"}`}>
                      {mine ? "You" : "Clinic"} ·{" "}
                      {new Date(m.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    </p>
                  </div>
                </li>
              );
            })}
            <div ref={listEndRef} />
          </ul>
        )}
      </div>

      {error && (
        <div className="border-t border-red-200 bg-red-50 px-4 py-2 text-xs text-red-700">{error}</div>
      )}

      {/* Input area — only after a reason is selected */}
      {selectedReason && (
        <form onSubmit={handleSend} className="border-t border-cyan-200 p-3">
          <label htmlFor="ds-message-input" className="sr-only">Message</label>
          <div className="flex items-end gap-2">
            <div className="relative flex-1">
              <textarea
                id="ds-message-input"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void handleSend(e as unknown as React.FormEvent);
                  }
                }}
                placeholder={isListening ? "Listening… speak now" : "Type or use the mic to dictate…"}
                rows={2}
                maxLength={2000}
                className={`w-full resize-none rounded-md border bg-white px-3 py-2 pr-10 text-sm text-cyan-950 placeholder:text-cyan-400 focus:outline-none focus:ring-1 ${
                  isListening
                    ? "border-red-400 focus:border-red-500 focus:ring-red-400"
                    : "border-cyan-300 focus:border-cyan-500 focus:ring-cyan-500"
                }`}
              />
              {/* Mic toggle */}
              {speechSupported && (
                <button
                  type="button"
                  onClick={toggleListening}
                  aria-label={isListening ? "Stop voice input" : "Start voice input"}
                  className={`absolute bottom-2 right-2 rounded-full p-1 transition ${
                    isListening
                      ? "bg-red-100 text-red-600 hover:bg-red-200"
                      : "bg-cyan-50 text-cyan-500 hover:bg-cyan-100 hover:text-cyan-700"
                  }`}
                >
                  {isListening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                </button>
              )}
            </div>
            <button
              type="submit"
              disabled={!draft.trim() || sending}
              className="inline-flex h-10 items-center justify-center gap-1 rounded-md bg-cyan-600 px-3 text-sm font-medium text-white shadow-sm transition hover:bg-cyan-700 disabled:cursor-not-allowed disabled:bg-slate-300"
            >
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              <span className="sr-only sm:not-sr-only">Send</span>
            </button>
          </div>
          {isListening && (
            <p className="mt-1.5 flex items-center gap-1.5 text-xs text-red-600">
              <span className="h-2 w-2 rounded-full bg-red-500 animate-pulse" />
              Recording — speak clearly, then tap the mic to stop
            </p>
          )}
        </form>
      )}
    </div>
  );
}

import { useRef, useState } from "react";
import { formatReply } from "./chat-format";
import useStickToBottom from "./useStickToBottom";
import { startRecording } from "./mic";

// Drawn in the button's text color, so they follow the theme.
const MicIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
    <rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v4" />
  </svg>
);
const StopIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" /></svg>
);

const METER_BARS = 24;
const SILENCE = 0.005; // sound level under which a recording holds no speech
const joinText = (a, b) => [a.trim(), b.trim()].filter(Boolean).join(" ");

async function wordsIn(wav) {
  const res = await fetch("/api/transcribe", { method: "POST", headers: { "Content-Type": "audio/wav" }, body: wav });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data.text;
}

const HISTORY_KEEP = 6; // trimmed — last few turns only, not the full session
// The server's own notices (rate limit, bad key, connection failures) arrive
// as tutor text but aren't part of the conversation — sending them back as
// the tutor's past replies confuses the model.
const NOTICE = /^(Rate limit reached|Invalid API key|Couldn't reach|Model connection failed|No model connected|Lost connection to the tutor|The tutor didn't answer)/;

// Fires only on: the "check my code" button or a typed question — never
// per keystroke, never on its own schedule. Each call sends the current
// code, any error from the last run, and a trimmed slice of recent chat
// history — not the full session.
export default function TutorChat({ lastRun, filename, code }) {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [mic, setMic] = useState("idle"); // idle | recording | transcribing
  const [micError, setMicError] = useState("");
  const follow = useStickToBottom(messages);
  const lastSentCode = useRef(null);
  const recording = useRef(null); // { rec, base, heard }
  const meter = useRef(null);

  // The newest sound level goes in at the right; the rest scroll left.
  const showLevel = (level) => {
    if (recording.current && level > SILENCE) recording.current.heard = true;
    const bars = meter.current?.children;
    if (!bars) return;
    for (let i = 0; i < bars.length - 1; i++) bars[i].style.height = bars[i + 1].style.height;
    bars[bars.length - 1].style.height = `${Math.min(18, 3 + level * 120)}px`;
  };

  const finishRecording = async () => {
    const current = recording.current;
    if (!current) return;
    recording.current = null;
    setMic("transcribing");
    try {
      const wav = await current.rec.stop();
      const text = current.heard ? await wordsIn(wav) : "";
      if (text) setInput(joinText(current.base, text));
      else setMicError("No words heard. Try again.");
    } catch (err) {
      setMicError(err.message || "Voice input failed.");
    }
    setMic("idle");
  };

  // Words appear in the box while the learner talks; stopping does a final
  // pass over the whole recording.
  const showWordsLive = async (current) => {
    while (recording.current === current) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      if (recording.current !== current || !current.heard) continue;
      try {
        const wav = await current.rec.snapshot();
        if (!wav) continue;
        const text = await wordsIn(wav);
        if (recording.current === current && text) setInput(joinText(current.base, text));
      } catch { /* the final pass reports any real problem */ }
    }
  };

  const toggleMic = async () => {
    if (mic === "recording") return finishRecording();
    setMicError("");
    try {
      const rec = await startRecording({ onLevel: showLevel, onLimit: finishRecording });
      recording.current = { rec, base: input, heard: false };
      setMic("recording");
      showWordsLive(recording.current);
    } catch (err) {
      setMicError(`Microphone unavailable (${err.name}).`);
    }
  };

  const send = async ({ trigger, question = null }) => {
    if (sending || (trigger === "manual" && mic !== "idle")) return;
    if (trigger === "manual" && !question?.trim()) return;

    const history = messages
      .filter((m) => (m.role === "user" || m.role === "tutor") && m.text?.trim() && !NOTICE.test(m.text))
      .slice(-HISTORY_KEEP)
      .map((m) => ({ role: m.role === "tutor" ? "assistant" : "user", content: m.text }));

    if (trigger === "manual") setMessages((m) => [...m, { role: "user", text: question }]);
    else if (trigger === "check") setMessages((m) => [...m, { role: "user", text: "Check my code" }]);

    if (trigger === "manual") setInput(""); // "Check my code" leaves unsent text in the box
    setSending(true);

    try {
      const res = await fetch("/api/tutor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trigger, question, lastRunPointer: lastRun?.pointer ?? null, filename, code, previousCode: lastSentCode.current, history }),
      });
      lastSentCode.current = code;
      if (!res.ok || !res.body) throw new Error(`Tutor request failed (${res.status})`);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let reply = "";
      setMessages((m) => [...m, { role: "tutor", text: "" }]);

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const line of decoder.decode(value).split("\n")) {
          if (!line.startsWith("data: ")) continue;
          const evt = JSON.parse(line.slice(6));
          if (evt.type === "text") {
            reply += evt.value;
            setMessages((m) => [...m.slice(0, -1), { role: "tutor", text: reply }]);
          }
          // The tutor is privately running the learner's code before answering;
          // shown until the real reply replaces it, never kept in history.
          if (evt.type === "status" && !reply) setMessages((m) => [...m.slice(0, -1), { role: "tutor", text: "", status: evt.value }]);
          if (evt.type === "error") throw new Error(evt.value);
        }
      }
      if (!reply.trim()) setMessages((m) => [...m.slice(0, -1), { role: "tutor", text: "The tutor didn't answer — try asking again." }]);
    } catch {
      setMessages((m) => [...m, { role: "tutor", text: "Lost connection to the tutor. Try asking again." }]);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="panel tutor-chat">
      <div className="chat-messages" ref={follow.ref} onScroll={follow.onScroll} role="log" aria-label="Tutor chat">
        {messages.map((m, i) => (
          <div key={i} className={`chat-msg chat-${m.role}`}>{m.text ? (m.role === "tutor" ? formatReply(m.text) : m.text) : (m.status && <em className="chat-status">{m.status}</em>)}</div>
        ))}
      </div>
      <div className="chat-input-row">
        <div className="chat-actions-row">
          <button className="check-code-btn" onClick={() => send({ trigger: "check" })} disabled={sending}>Check my code</button>
        </div>
        <div className="chat-input-wrap">
          <textarea
            rows={1}
            className={mic === "idle" ? undefined : "chat-dictating"}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.shiftKey) return;
              e.preventDefault();
              send({ trigger: "manual", question: input });
            }}
            placeholder="Ask the tutor…"
            aria-label="Ask the tutor"
            readOnly={mic !== "idle"}
            disabled={sending}
          />
          <button
            className={`mic-btn${mic === "recording" ? " mic-btn--active" : ""}`}
            onClick={toggleMic}
            disabled={sending || mic === "transcribing"}
            aria-label={mic === "recording" ? "Stop recording" : "Speak your question"}
            title={mic === "recording" ? "Stop recording" : "Speak your question"}
          >
            {mic === "recording" ? <StopIcon /> : mic === "transcribing" ? "…" : <MicIcon />}
          </button>
        </div>
        <div className="mic-status" role="status" hidden={mic === "idle"}>
          {mic === "recording" ? <><span className="mic-dot" /> Recording</> : "Writing it out…"}
          <div className="mic-meter" ref={meter} aria-hidden="true" hidden={mic !== "recording"}>
            {Array.from({ length: METER_BARS }, (_, i) => <span key={i} />)}
          </div>
        </div>
        {micError && <div className="chat-system" role="status">{micError}</div>}
      </div>
    </div>
  );
}

// Records the microphone as the 16 kHz mono WAV the local speech engine reads
// (server/src/transcribe.js), reporting the sound level while it does.
const RATE = 16000;
const MAX_MS = 120_000;

export async function startRecording({ onLevel, onLimit }) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const recorder = new MediaRecorder(stream);
  const chunks = [];
  recorder.ondataavailable = (e) => chunks.push(e.data);
  recorder.start(250);

  const meterCtx = new AudioContext();
  const analyser = meterCtx.createAnalyser();
  meterCtx.createMediaStreamSource(stream).connect(analyser);
  const buf = new Float32Array(analyser.fftSize);
  const meter = setInterval(() => {
    analyser.getFloatTimeDomainData(buf);
    onLevel(Math.sqrt(buf.reduce((sum, v) => sum + v * v, 0) / buf.length));
  }, 80);
  const limit = setTimeout(onLimit, MAX_MS);

  const wav = () => toWav(new Blob(chunks, { type: recorder.mimeType }));
  return {
    // The recording so far, for showing words while the learner is talking.
    snapshot: () => (chunks.length ? wav() : null),
    async stop() {
      clearTimeout(limit);
      clearInterval(meter);
      meterCtx.close();
      await new Promise((resolve) => { recorder.onstop = resolve; recorder.stop(); });
      stream.getTracks().forEach((t) => t.stop());
      return wav();
    },
  };
}

async function toWav(blob) {
  const ctx = new AudioContext();
  const audio = await ctx.decodeAudioData(await blob.arrayBuffer()).finally(() => ctx.close());
  const offline = new OfflineAudioContext(1, Math.ceil(audio.duration * RATE), RATE);
  const source = offline.createBufferSource();
  source.buffer = audio;
  source.connect(offline.destination);
  source.start();
  const samples = (await offline.startRendering()).getChannelData(0);

  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const tag = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  tag(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); tag(8, "WAVE");
  tag(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true); view.setUint32(28, RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  tag(36, "data"); view.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true));
  return new Blob([view], { type: "audio/wav" });
}

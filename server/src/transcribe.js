// Voice input for the tutor chat: speech to text on this computer with
// whisper.cpp (server/vendor/whisper, put there by scripts/fetch-whisper.cjs).
// The recording is a temporary file, deleted as soon as it has been read.
import { execFile } from "node:child_process";
import { writeFile, unlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "vendor", "whisper");
const EXE = path.join(DIR, "whisper-cli.exe");
const MODEL = path.join(DIR, "ggml-base.en-q5_1.bin");

// Speed: the engine normally works through a 30-second window however short
// the recording is. Sizing the window to the recording (50 units a second,
// with room to spare), greedy decoding and more threads took a short question
// from 1.5 s to under 0.5 s on a 12-thread PC.
function speedArgs(wav) {
  const seconds = (wav.length - 44) / 32000; // 16 kHz, 16-bit, mono
  const window = Math.min(1500, Math.max(384, Math.ceil(seconds * 50) + 128));
  return ["-ac", String(window), "-bs", "1", "-bo", "1", "-t", String(Math.min(6, os.availableParallelism()))];
}

export async function transcribe(wav) {
  if (!existsSync(EXE) || !existsSync(MODEL)) throw new Error("The speech engine isn't in this copy of Tu-Torus.");
  // A relative file name with cwd set: whisper-cli can't open non-ASCII paths,
  // and the temp folder's path contains the Windows user name.
  const name = `tu-torus-voice-${randomUUID()}.wav`;
  const file = path.join(os.tmpdir(), name);
  await writeFile(file, wav);
  try {
    const out = await new Promise((resolve, reject) => {
      execFile(EXE, ["-m", MODEL, "-f", name, "-nt", "-np", ...speedArgs(wav)], { cwd: os.tmpdir(), timeout: 120_000, windowsHide: true },
        (err, stdout) => (err ? reject(new Error("The speech engine couldn't read that recording.")) : resolve(stdout)));
    });
    // Drop the engine's markers for non-speech: [BLANK_AUDIO], (coughs).
    return out.replace(/\[[^\]]*\]|\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  } finally {
    await unlink(file).catch(() => {});
  }
}

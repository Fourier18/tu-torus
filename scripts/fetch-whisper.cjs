// Puts the local speech engine (whisper.cpp + an English model) in
// server/vendor/whisper/, which the packaged app ships. Both files are checked
// against their published SHA-256. usage: node scripts/fetch-whisper.cjs
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

const OUT = path.join(__dirname, "..", "server", "vendor", "whisper");
const ENGINE = {
  name: "whisper-bin-x64.zip",
  url: "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip",
  sha256: "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b",
};
const MODEL = {
  name: "ggml-base.en-q5_1.bin",
  url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en-q5_1.bin",
  sha256: "4baf70dd0d7c4247ba2b81fafd9c01005ac77c2f9ef064e00dcf195d0e2fdd2f",
};

async function download({ name, url, sha256 }, dir) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${name}: ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  const got = crypto.createHash("sha256").update(data).digest("hex");
  if (got !== sha256) throw new Error(`${name}: checksum mismatch (${got})`);
  const file = path.join(dir, name);
  fs.writeFileSync(file, data);
  console.log(`${name}: ${data.length} bytes, checksum ok`);
  return file;
}

(async () => {
  if (fs.existsSync(path.join(OUT, "whisper-cli.exe")) && fs.existsSync(path.join(OUT, MODEL.name))) return;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "whisper-"));
  const zip = await download(ENGINE, tmp);
  const unpacked = path.join(tmp, "unpacked");
  fs.mkdirSync(unpacked);
  execFileSync(path.join(process.env.SystemRoot, "System32", "tar.exe"), ["-xf", zip, "-C", unpacked]);
  const bin = fs.existsSync(path.join(unpacked, "Release")) ? path.join(unpacked, "Release") : unpacked;
  fs.mkdirSync(OUT, { recursive: true });
  for (const f of fs.readdirSync(bin)) {
    if (f === "whisper-cli.exe" || (/\.dll$/i.test(f) && !/sdl2/i.test(f))) fs.copyFileSync(path.join(bin, f), path.join(OUT, f));
  }
  fs.copyFileSync(await download(MODEL, tmp), path.join(OUT, MODEL.name));
  fs.rmSync(tmp, { recursive: true, force: true });
})().catch((err) => { console.error(err.message); process.exit(1); });

// Run from the project checkout. Local files only, never overwrite a delivery.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../../../..");
const maxBytes = 16 * 1024 * 1024;
const input = file => ["-protocol_whitelist", "file", "-i", resolve(file)];
const ffmpeg = (...args) => execFileSync("ffmpeg", ["-nostdin", "-hide_banner", "-v", "error", "-xerror", "-n", ...args],
  { stdio: ["ignore", "ignore", "inherit"] });

function probe(file) {
  if (!statSync(file).isFile()) throw Error("通常のファイルを指定してください。");
  const { streams, format } = JSON.parse(execFileSync("ffprobe",
    ["-v", "error", "-show_streams", "-show_format", "-of", "json", ...input(file)], { encoding: "utf8" }));
  const video = streams.find(s => s.codec_type === "video" && !s.disposition?.attached_pic);
  const audio = streams.find(s => s.codec_type === "audio");
  const seconds = Number(video?.duration ?? audio?.duration ?? format.duration);
  if (!Number.isFinite(seconds) || seconds <= 0) throw Error("素材の長さを確認できません。");
  return { video, audio, seconds, format };
}

function check(file, expected) {
  const { video: v, audio: a, seconds, format } = probe(file);
  if (extname(file).toLowerCase() !== ".mp4" || !format.format_name.split(",").includes("mp4") || !v)
    throw Error("映像の入ったMP4を指定してください。");
  if (Number(format.size) > maxBytes) throw Error("公式X用の上限16 MiBを超えています。");
  if (expected !== undefined && (Math.abs(seconds - expected) > 1 / 60 || !a))
    throw Error("ロゴ追加後の尺と音声を確認してください。");
  if (a && Math.abs(Number(a.duration) - seconds) > 0.05) throw Error("映像と音声の長さが50 msを超えてずれています。");
  ffmpeg(...input(file), "-map", "0:v:0", "-map", "0:a:0?", "-f", "null", "-");
  console.log([basename(file), seconds + " 秒", format.size + " bytes", v.codec_name, v.pix_fmt,
    v.width + "×" + v.height, v.avg_frame_rate + " fps", a ? [a.codec_name, a.sample_rate + " Hz", a.channels + " ch"].join(" ") : "音声なし"].join(" / "));
  if (!a || v.codec_name !== "h264" || v.pix_fmt !== "yuv420p" || a.codec_name !== "aac" || a.sample_rate !== "48000" || a.channels !== 2 || v.width !== 1080 || v.height !== 1350 || v.avg_frame_rate !== "60/1")
    console.warn("標準の書き出し設定と異なります。依頼内容と照合してください。");
  return seconds;
}

// The search box is part of the approved video for both the storyboard and the final cut.
function logoSources(media = join(root, "src/worker/private/x/media")) {
  const markName = "dakenbu-logo-search-fixed.mp4";
  const missing = name => Error(name + " がありません。採用素材のフォルダーを指定してください。");
  let folder;
  try {
    // Follow directory links before join can collapse a subsequent "..".
    folder = realpathSync.native(media);
  } catch {
    throw missing(markName);
  }
  function approved(name, digest) {
    const file = join(folder, name);
    if (!existsSync(file) || !statSync(file).isFile()) throw missing(name);
    if (createHash("sha256").update(readFileSync(file)).digest("hex") !== digest)
      throw Error(name + " が採用素材と一致しません。元のファイルを確認してください。");
    return file;
  }
  return {
    mark: approved(markName, "c828cfc87b8410c921c962cec963aceabee5cd7d19d551a86d6f642a69e00d76"),
    theme: approved("dakenbu-logo.wav", "4f806772eac9e3c224d03902621abebcc30e4b7dcdb6aae742e60048a03ed747"),
  };
}

function writeVideo(output, expected, ...args) {
  if (existsSync(output) || extname(output).toLowerCase() !== ".mp4") throw Error("出力先には新しいMP4名を指定してください。");
  const folder = realpathSync.native(dirname(output));
  const temp = mkdtempSync(join(folder, ".dakenbu-video-"));
  try {
    const result = join(temp, basename(output));
    ffmpeg(...args, "-map_metadata", "-1", "-map_chapters", "-1", "-movflags", "+faststart", result);
    check(result, expected);
    copyFileSync(result, output, constants.COPYFILE_EXCL);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function logo(output, media) {
  const { mark, theme } = logoSources(media);
  writeVideo(output, 2.5, ...input(mark), ...input(theme), "-map", "0:v:0", "-map", "1:a:0",
    "-c:v", "copy", "-c:a", "aac", "-b:a", "256k");
}

function finish(main, output, media) {
  const { mark, theme } = logoSources(media);
  main = realpathSync.native(main);
  const { video, audio, seconds } = probe(main);
  if (!video || !audio || video.width * 5 !== video.height * 4)
    throw Error("この合成には音声付きで幅と高さの比が4対5の本編を使います。");
  if (Math.abs(Number(audio.duration) - seconds) > 0.05) throw Error("本編の音声と映像の長さをそろえてください。");

  const body = Math.round(seconds * 60) / 60;
  const picture = "setpts=PTS-STARTPTS,fps=60,scale=1080:1350:flags=lanczos:out_color_matrix=bt709,setsar=1,format=yuv420p";
  const sound = "asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo";
  const graph = [
    "[0:v:0]" + picture + "[body]", "[1:v:0]" + picture + "[logo]",
    "[0:a:0]" + sound + ",apad,atrim=duration=" + body + "[mix]", "[2:a:0]" + sound + "[theme]",
    "[body][mix][logo][theme]concat=n=2:v=1:a=1[v][a]",
  ].join(";");
  writeVideo(output, body + 2.5, ...input(main), ...input(mark), ...input(theme), "-filter_complex", graph,
    "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-crf", "15", "-r", "60", "-preset", "medium",
    "-pix_fmt", "yuv420p", "-g", "120", "-maxrate", "8M", "-bufsize", "12M", "-colorspace", "bt709",
    "-color_primaries", "bt709", "-color_trc", "bt709", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2");
}

function preview(file) {
  const seconds = check(file);
  const folder = dirname(file);
  const read = name => existsSync(join(folder, name)) ? readFileSync(join(folder, name)) : null;
  const escape = s => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const card = (name, title) => {
    const raw = read(name + ".txt");
    if (!raw) return "";
    const text = new TextDecoder("utf-8", { fatal: true }).decode(raw).replace(/\r\n?/gu, "\n").trim().normalize("NFC");
    if (!text || raw.length > 4096 || [...text].length > 280 || /[\p{Cc}]/u.test(text.replaceAll("\n", "")))
      throw Error(name + ".txt の文字数・改行・制御文字を確認してください。");
    const copy = text.split("\n").map(line => /^https:\/\/dakenbu\.com\/[^\s<>"']*$/u.test(line)
      ? '<a target="_blank" rel="noopener noreferrer" href="' + escape(line) + '">' + escape(line) + '</a>'
      : escape(line)).join("\n");
    return '<article><h2>' + title + '</h2><p id="' + name + '">' + copy + '</p><button data-copy="' + name + '">' + (name === "post" ? "本文" : "返信") + 'をコピー</button></article>';
  };
  const cover = read("cover.png");
  const cards = card("post", "動画付きの投稿案") + card("reply", "返信案");
  const fields = {
    filename: escape(basename(file)), seconds: String(seconds),
    poster: cover ? 'poster="data:image/png;base64,' + cover.toString("base64") + '"' : "",
    video: readFileSync(file).toString("base64"), cards: cards ? "<div>" + cards + "</div>" : "",
  };
  const html = readFileSync(join(import.meta.dirname, "../assets/preview.html"), "utf8")
    .replace(/\{\{(\w+)\}\}/g, (_, key) => fields[key]);
  const dest = join(folder, "preview.html");
  writeFileSync(dest, html, { flag: "wx", mode: 0o600 });
  console.log(dest);
}

try {
  const [command, ...args] = process.argv.slice(2);
  if (command === "logo" && (args.length === 1 || args.length === 2)) logo(...args);
  else if (command === "finish" && (args.length === 2 || args.length === 3)) finish(...args);
  else if (command === "check" && args.length === 1) check(args[0]);
  else if (command === "preview" && args.length === 1) preview(args[0]);
  else throw Error("video.mjs logo ロゴ.mp4 [素材フォルダー] | finish 本編.mp4 完成.mp4 [素材フォルダー] | check 完成.mp4 | preview 完成.mp4");
} catch (err) {
  console.error(err.code === "EEXIST" ? "同名ファイルがあります。新しい版のフォルダーを使ってください。" : err.message);
  process.exitCode = 1;
}

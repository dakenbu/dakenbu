// PC 版 Chrome で npm run build -- --mode recording の後、npm run test:typing-recording。
// 延長戦のローマ字入力を、一時プロファイルとループバックの Worker・一時 D1 で試す。
// 1. URL 指定なし、通常開始、共有拒否、共有非対応で、録画せずに打てることを確かめる。
// 2. 同意後、試験ページの練習枠と四隅だけを撮った PNG から無音の共有映像を作る。
//    見本を再確認して開始し、目印を一つ隠してから枠を移動。録画だけを止め、打鍵を続けて途中終了する。
// 3. 記録票から直接ダウンロードし、破棄後に一時 URL が無効になることを確かめる。
//    別の空タブで保存ファイルを最後まで復号し、
//    寸法、余白、細線、移動前後の枠内の色、枠外の紫と四隅の目印の混入を調べる。試験不能も失敗とする。
// 上の操作と通常の表示、製品ページ内の MediaRecorder.start と共有トラック・ストリームの
// clone を調べる。録画停止後は残り時間が1秒分ずつ2回減る間に入力し、表示も確認する。
// 新規タブと製品ページの例外は各試験の後片付け直前まで監視する。
// 検査点の間だけの表示、別 API や Worker 内での録画・複製、意図的なすり抜け、
// 後片付け開始後の例外は検査対象外。
// 実画面・実音声・権限ダイアログは使わない。ページ倍率100%、密度1倍・2倍の合成映像に限り、他の画面・
// 入力方式・ブラウザ、完走、上限、滑らかさ、音ずれ、遅延、通常ビルドは対象外。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { localWorker, migrateTestDatabase } from "./local-worker.mjs";

let worker, browser, origin;
before(async () => {
  worker = localWorker();
  ({ origin } = await worker.ready);
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  await migrateTestDatabase(await worker.getD1Database("DB"));
  browser = await chromium.launch({
    channel: "chrome", timeout: 10000,
    // route の対象にならないフォントの事前接続も外へ出さない。
    args: ["--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      "--disable-background-networking", "--mute-audio"],
  });
}, { timeout: 20000 });
after(async () => {
  const results = await Promise.allSettled([browser?.close(), worker?.dispose()]);
  for (const result of results) if (result.status === "rejected") throw result.reason;
}, { timeout: 10000 });

const viewport = { width: 1280, height: 960 };
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const startRecording = "録画してスタート";
const save = "動画をダウンロード";
const discard = "動画を破棄";

function installSource(mode) {
  localStorage.setItem("dakenbu_sound_enabled", "false");
  const source = window.testSource = {
    requests: [], devices: 0, starts: 0, tracks: new Set(), times: [], sizes: new Set(), missed: 0,
  };
  // 本番の Worker 往復時間と切り抜き寸法、目印の欠落時の不採用を記録する。
  const bitmapSizes = new WeakMap();
  window.Worker = class extends Worker {
    constructor(...args) {
      super(...args);
      // 製品の onmessage より先に登録し、解放前の寸法だけを控える。
      this.addEventListener("message", ({ data }) => {
        if (data?.bitmap) bitmapSizes.set(data.bitmap, `${data.bitmap.width}×${data.bitmap.height}`);
      });
    }
  };
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (message, ...args) {
    if (message?.frame instanceof VideoFrame && message.target?.phase === "live") {
      const start = performance.now();
      const missing = source.missing;
      this.addEventListener("message", ({ data }) => {
        if (data.id !== message.id) throw new Error("切り抜きの応答が一致しません");
        if (data.bitmap) {
          source.times.push(performance.now() - start);
          const size = bitmapSizes.get(data.bitmap);
          if (!size) throw new Error("切り抜きの寸法を取得できません");
          source.sizes.add(size);
        }
        if (missing && data.bitmap === null) source.missed++;
      }, { once: true });
    }
    return post.call(this, message, ...args);
  };
  if (mode === "noRecorder") {
    delete window.MediaRecorder;
  } else {
    // 実際の録画器に処理を任せ、次の検査までに停止した録画も数える。
    const start = MediaRecorder.prototype.start;
    MediaRecorder.prototype.start = function (...args) {
      const result = start.apply(this, args);
      source.recorder = this;
      source.starts++;
      return result;
    };
  }
  const cloneTrack = MediaStreamTrack.prototype.clone;
  MediaStreamTrack.prototype.clone = function () {
    const copy = cloneTrack.call(this);
    if (source.tracks.has(this)) source.tracks.add(copy);
    return copy;
  };
  // 別のストリームに入れ直した共有トラックや、複製の複製も追う。
  const cloneStream = MediaStream.prototype.clone;
  MediaStream.prototype.clone = function () {
    const copy = cloneStream.call(this);
    const originals = this.getVideoTracks();
    copy.getVideoTracks().forEach((track, i) => {
      if (source.tracks.has(originals[i])) source.tracks.add(track);
    });
    return copy;
  };
  MediaDevices.prototype.getUserMedia = async () => {
    source.devices++;
    throw new Error("カメラ・マイクは使用禁止");
  };
  MediaDevices.prototype.getDisplayMedia = mode === "unsupported" ? undefined : async options => {
    source.requests.push(options);
    if (mode !== "record" || source.requests.length !== 1) throw new DOMException("", "NotAllowedError");
    const canvas = document.createElement("canvas");
    canvas.width = innerWidth * devicePixelRatio;
    canvas.height = innerHeight * devicePixelRatio;
    source.context = canvas.getContext("2d");
    const stream = canvas.captureStream(12);
    [source.track] = stream.getVideoTracks();
    source.tracks.add(source.track);
    return stream;
  };
}

async function open(t, mode, density = 1) {
  const context = await browser.newContext({
    viewport, deviceScaleFactor: density, locale: "ja-JP", reducedMotion: "reduce",
    serviceWorkers: "block", acceptDownloads: true, permissions: [],
  });
  const errors = [], downloads = [], extraPages = new Set();
  t.after(async () => {
    try {
      assert.equal(extraPages.size, 0, "試験の復号用以外にページが開きました");
      assert.deepEqual(errors, []);
    } finally {
      await context.close(); // Playwright の一時ダウンロードも削除する。
    }
  }, { timeout: 5000 });
  await context.routeWebSocket(/.*/, socket => socket.close());
  await context.route("**/*", async route => {
    const request = route.request();
    if (new URL(request.url()).origin !== origin) return route.abort();
    if (request.resourceType() !== "document") return route.continue();
    const response = await route.fetch({ maxRedirects: 0, timeout: 5000 });
    await route.fulfill({ response, headers: {
      ...response.headers(),
      "permissions-policy": "display-capture=(), camera=(), microphone=()",
      "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self' blob:",
    } });
  });
  const page = await context.newPage();
  context.on("page", other => extraPages.add(other)); // すぐ閉じたページも残す。
  page.on("pageerror", error => errors.push(error.message));
  page.on("frameattached", () => errors.push("共有要求を検査できない子フレームが追加されました"));
  page.on("download", download => downloads.push(download));
  page.setDefaultTimeout(6000);
  await page.addInitScript(installSource, mode);
  await page.goto(origin + "/practice/overtime" + (mode === "plain" ? "" : "?recording=1"));
  await page.locator(".exercise-start:enabled").waitFor();
  const record = button(page, startRecording);
  if (["plain", "unsupported", "noRecorder"].includes(mode)) assert.equal(await record.count(), 0);
  else await record.waitFor();
  async function check(requests, { starts = 0, files = 0 } = {}) {
    const observed = await page.evaluate(() => {
      const { requests, devices, starts } = window.testSource;
      return { requests, devices, starts, outerWidth: window.outerWidth, outerHeight: window.outerHeight };
    });
    assert.deepEqual(observed.requests, Array.from({ length: requests }, () => ({
      video: {
        width: { ideal: Math.max(viewport.width, observed.outerWidth ?? 0) * 2 },
        height: { ideal: Math.max(viewport.height, observed.outerHeight ?? 0) * 2 },
      },
      audio: false, selfBrowserSurface: "include",
    })));
    assert.equal(observed.devices, 0);
    assert.equal(observed.starts, starts, `MediaRecorder の開始は ${starts} 回のはずです`);
    assert.equal(downloads.length, files);
    assert.deepEqual(errors, []);
  }
  async function decode(file) {
    const decoder = await context.newPage();
    extraPages.delete(decoder);
    return decoder.evaluate(inspect, { file: file.toString("base64"), density });
  }
  await check(0);
  return { page, check, decode };
}

async function consent(page, check) {
  await button(page, startRecording).click();
  const dialog = page.getByRole("dialog", { name: "練習画面を録画しますか？" });
  await dialog.waitFor();
  assert.equal(await dialog.getByRole("checkbox", { name: /練習の音を入れる/ }).isChecked(), false);
  await check(0);
  await button(dialog, "同意して共有範囲を選ぶ").click();
  await dialog.waitFor({ state: "hidden" });
  await check(1);
}

async function typeCorrect(page, count) {
  const key = await page.locator(".prompt-cursor").innerText();
  assert.equal(key.length, 1);
  await page.keyboard.type(key === "␣" ? " " : key);
  await page.locator(`.overtime-interval [aria-valuenow="${count}"]`).waitFor();
}

async function finish(page, count) {
  await button(page, "終了").click();
  const result = page.locator(".overtime-result");
  await result.getByRole("heading", { name: "途中終了" }).waitFor();
  assert.ok((await result.textContent()).includes(`正打${count}打ミス0回`));
  return result;
}

for (const [mode, title] of [
  ["plain", "URL 指定なし"], ["normal", "録画対応時の通常開始"],
  ["denied", "共有の拒否後"], ["unsupported", "画面共有非対応"],
  ["noRecorder", "MediaRecorder 非対応"],
]) {
  test(`${title}でも録画なしで練習できる`, { timeout: 15000 }, async t => {
    const { page, check } = await open(t, mode);
    if (mode === "denied") {
      await consent(page, check);
      await page.getByText(/共有を開始できませんでした/).waitFor();
    }
    await page.locator(".exercise-start").click();
    await page.locator(".start-countdown").waitFor();
    const recording = page.locator(".recording-panel, .recording-markers, .recording-result");
    assert.equal(await recording.count(), 0);
    await typeCorrect(page, 1);
    assert.equal(await recording.count(), 0);
    await finish(page, 1);
    assert.equal(await recording.count(), 0);
    await check(mode === "denied" ? 1 : 0);
  });
}

// 共有元の中でのみ位置と識別色を変える。製品の目印、検出、切り抜き、録画処理はそのまま使う。
async function showFrame(page, stage) {
  const frame = page.locator(".recording-frame");
  assert.equal(await frame.locator("svg[data-corner]").count(), 4);
  const box = await frame.boundingBox();
  assert.ok(box, "試験用の練習枠が見えません");
  assert.equal(box.width, 944);
  assert.equal(box.height, 654);
  const png = await frame.screenshot({ scale: "device" });
  await page.evaluate(async ({ png, stage, box }) => {
    let image = await createImageBitmap(new Blob([Uint8Array.fromBase64(png)], { type: "image/png" }));
    // スクリーンショットは両端を CSS px 単位で外側に丸めてから倍率を掛ける。
    const clipWidth = Math.ceil(box.x + box.width) - Math.floor(box.x);
    const clipHeight = Math.ceil(box.y + box.height) - Math.floor(box.y);
    if (image.width !== clipWidth * devicePixelRatio || image.height !== clipHeight * devicePixelRatio) {
      throw new Error(`試験用の練習枠が想定と異なります（${image.width}×${image.height}）`);
    }
    if (stage === "moved" && devicePixelRatio === 2) {
      // 移動後だけ右と下の帯を1画素内にずらす。印や枠内の画素は拡縮しない。
      const { width, height } = image;
      const band = 39 * devicePixelRatio;
      const work = new OffscreenCanvas(width, height).getContext("2d");
      work.drawImage(image, 0, 0);
      image.close();
      work.putImageData(work.getImageData(width - band, 0, band, height), width - band - 1, 0);
      work.putImageData(work.getImageData(0, height - band, width, band), 0, height - band - 1);
      image = await createImageBitmap(work.canvas, 0, 0, width - 1, height - 1);
    }
    const source = window.testSource;
    const ctx = source.context;
    const w = image.width / devicePixelRatio, h = image.height / devicePixelRatio;
    if (192 + w > innerWidth || 144 + h > innerHeight) throw new Error("試験映像に四隅が収まりません");
    ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
    clearInterval(source.timer);
    source.image?.close();
    source.image = image;
    source.frames = 0;
    function draw() {
      if (source.track.readyState === "ended") {
        clearInterval(source.timer);
        image.close();
        return;
      }
      // 移動直前の3枚は左上の印がなく、内側の識別色も異なる。
      source.missing = source.hideCorner || (stage === "moved" && source.frames < 3);
      const [x, y] = stage === "moved" && !source.missing ? [192, 144] : [24, 24];
      ctx.fillStyle = "#ff00ff";
      ctx.fillRect(0, 0, innerWidth, innerHeight);
      ctx.drawImage(image, x, y, w, h);
      // 33px の目印と周囲 3px は保ち、四辺の内縁まで紫にする。
      for (const left of [x, x + w - 39]) ctx.fillRect(left, y + 39, 39, h - 78);
      for (const top of [y, y + h - 39]) ctx.fillRect(x + 39, top, w - 78, 39);
      if (source.missing) ctx.fillRect(x, y, 39, 39);
      ctx.fillStyle = source.missing ? "#00ff00" : { preview: "#00e0e0", countdown: "#0040ff", moved: "#ff8000" }[stage];
      ctx.fillRect(x + 60, y + 60, 20, 20);
      ctx.fillRect(x + 60, y + 84, 2 + source.frames++ % 18, 4);
      // 原画の1画素ごとに白黒を交互に置く。幅・高さが1画素変わると中央でぼけやすい。
      function stripes(left, top, horizontal = false) {
        ctx.save();
        ctx.translate(x + left, y + top);
        if (horizontal) ctx.transform(0, 1, 1, 0, 0, 0);
        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, 56, 20);
        ctx.fillStyle = "black";
        const pixel = 1 / devicePixelRatio;
        for (let dx = 0; dx < 56; dx += 2 * pixel) ctx.fillRect(dx, 0, pixel, 20);
        ctx.restore();
      }
      stripes(96, 60);
      stripes(472 - 28, 327 - 10);
      stripes(60, 327 - 28, true);
    }
    draw();
    source.timer = setInterval(draw, 100);
  }, { png: png.toString("base64"), stage, box });
}

// 見本はその Canvas、動画はダウンロードしたバイト列を独立に検査する。
async function inspect({ file, density }) {
  const canvas = file ? document.createElement("canvas") : document.querySelector(".recording-sample canvas");
  const scale = file ? 2 : density;
  if (!file) {
    const { left, right, top, bottom } = canvas.getBoundingClientRect();
    const points = [
      [left + 2, top + 2], [right - 2, top + 2], [left + 2, bottom - 2], [right - 2, bottom - 2],
      [(left + right) / 2, (top + bottom) / 2],
    ];
    if (!canvas.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
        points.some(([x, y]) => document.elementFromPoint(x, y) !== canvas)) {
      throw new Error("録画の見本が見えません");
    }
  }
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  function readFrame() {
    const { width, height } = canvas;
    // 944×654 CSS px の延長戦。見本は原寸、動画は共有の密度によらず同じ寸法。
    const [expectedWidth, expectedHeight] = file || density === 2 ? [1720, 1140] : [854, 564];
    if (width !== expectedWidth || height !== expectedHeight) {
      throw new Error(`練習枠の寸法が目標から外れています（${width}×${height}）`);
    }
    const { data } = ctx.getImageData(0, 0, width, height);
    // 1倍の共有では854×564を2倍で (6, 6) に置く。2倍の移動後は右と下だけ1画素余る。
    const padding = file && density === 1 ? 6 : 0;
    const sample = padding + 24 * scale;
    const color = 4 * (sample * width + sample);
    const [r, g, b] = data.subarray(color, color + 3);
    const moved = r > 180 && g > 70 && g < 180 && b < 70;
    const trailing = file && density === 2 && moved ? 1 : padding;
    // 目印の外周は 33px 角、太さ 3px の墨色。圧縮後も残る四辺の内側を調べる。
    const dark = (x, y) => data[4 * (y * width + x) + 1] < 110;
    // 四辺に墨色がないか調べる。映像の外に出る部分は除く。
    function blank(x, y, size) {
      const filled = (x, y) => x >= 0 && y >= 0 && x < width && y < height && dark(x, y);
      for (let i = 0; i <= size; i++) {
        if (filled(x + i, y) || filled(x + i, y + size) || filled(x, y + i) || filled(x + size, y + i)) return false;
      }
      return true;
    }
    const side = 30 * scale, cell = 3 * scale;
    function marker(x, y) {
      for (let i = 0; i <= side; i += cell) {
        if (!dark(x + i, y) || !dark(x + i, y + side) || !dark(x, y + i) || !dark(x + side, y + i)) return false;
      }
      // 目印の内外にある幅 3px の余白も確かめ、「口」や「見」と区別する。
      return blank(x + cell, y + cell, side - 2 * cell) && blank(x - cell, y - cell, side + 2 * cell);
    }
    let ink = 0;
    for (let y = 0, p = 0; y < height; y++) {
      for (let x = 0; x < width; x++, p += 4) {
        if (x < padding || y < padding || x >= width - trailing || y >= height - trailing) {
          // 背景色 #F7F6F0 と比較し、動画圧縮による色のずれだけ許容する。
          if (Math.abs(data[p] - 247) > 24 || Math.abs(data[p + 1] - 246) > 24 || Math.abs(data[p + 2] - 240) > 24) {
            throw new Error(`動画の余白が背景色ではありません（${x}, ${y}）`);
          }
        }
        if (data[p + 1] >= 110) continue;
        if (data[p] > 165 && data[p + 2] > 165) throw new Error("枠外の紫が混入しました");
        if (Math.min(x - padding, y - padding, width - trailing - 1 - x, height - trailing - 1 - y) < 2 * scale) {
          throw new Error("枠の端に余白以外が映っています");
        }
        if (x + side < width && y + side < height && marker(x, y)) throw new Error("四隅の目印が混入しました");
        const centerStripes = Math.abs(x - width / 2) <= 30 * scale && Math.abs(y - height / 2) <= 12 * scale;
        if (!centerStripes && Math.abs(x - width / 2) < (width - 2 * padding) / 4) ink++;
      }
    }
    if (ink < 100) throw new Error("練習枠の中身を確認できません");
    // 同じ間隔の白黒16組の明度差を符号付きで平均する。線の位相は切り抜く位置による。
    const step = scale / density;
    function checkStripes(x, y, stride = 1) {
      function contrast(offset) {
        let sum = 0;
        for (let i = 0; i < 16; i++) {
          const p = 4 * (y * width + x + (offset + i * 2 * step) * stride);
          sum += data[p + 1] - data[p + 4 * step * stride + 1];
        }
        return Math.abs(sum) / 16;
      }
      const delta = Math.max(contrast(0), contrast(1));
      if (delta < 60) throw new Error(`原画の細線を区別できません（${x}, ${y}、明度差 ${delta}）`);
    }
    checkStripes(padding + 60 * scale, sample);
    checkStripes(width / 2 - 16 * step, height / 2);
    checkStripes(sample, height / 2 - 16 * step, width);
    if (r < 70 && g > 180 && b < 70) throw new Error("目印が欠けた画像が混入しました");
    if (r < 70 && g > 160 && b > 160) return "preview";
    if (r < 70 && g < 125 && b > 180) return "countdown";
    if (moved) return "moved";
    throw new Error("枠内の識別色がありません");
  }
  if (!file) return readFrame();

  const video = document.createElement("video");
  video.muted = true;
  video.playbackRate = 0.5;
  const url = URL.createObjectURL(new Blob([Uint8Array.fromBase64(file)]));
  const stages = [];
  try {
    await new Promise((resolve, reject) => {
      video.onerror = () => reject(new Error("保存した動画を復号できません"));
      video.onended = resolve;
      function frame(_, { presentedFrames }) {
        try {
          if (presentedFrames !== stages.length + 1) throw new Error("未検査のフレームがあります");
          if (!stages.length) {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            if (canvas.width % 2 || canvas.height % 2) throw new Error("動画の寸法が奇数です");
          } else if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
            throw new Error("録画中に動画の寸法が変わりました");
          }
          ctx.drawImage(video, 0, 0);
          stages.push(readFrame());
          video.requestVideoFrameCallback(frame);
        } catch (error) { reject(error); }
      }
      video.requestVideoFrameCallback(frame);
      video.src = url;
      video.play().catch(reject);
    });
    const { droppedVideoFrames, totalVideoFrames } = video.getVideoPlaybackQuality();
    if (droppedVideoFrames || totalVideoFrames !== stages.length) throw new Error("復号した全コマを検査できませんでした");
    return { stages, width: canvas.width, height: canvas.height };
  } finally {
    video.pause();
    URL.revokeObjectURL(url);
  }
}

const playbackControls = "video, audio, dialog[open], select, input[type=range], input[type=number]";

async function checkNoPlayback(page) {
  assert.deepEqual(await page.evaluate(() => window.testSource.playback), [], "停止中の再生・編集要素の記録が空ではありません");
  const controls = page.locator(`${playbackControls}, .recording-sample, .recording-markers, canvas, iframe, [role=slider]`);
  assert.equal(await controls.count(), 0, "録画停止後に再生・編集用の要素や録画の目印が残っています");
  assert.doesNotMatch(await page.locator("body").innerText(), /再生|編集|プレビュー|トリミング|切り出/);
}

async function waitAfterStop(page, condition, arg, message, deadline = performance.now() + 3000) {
  const timeout = Math.ceil(deadline - performance.now());
  assert.ok(timeout > 0, message);
  try {
    const value = await page.waitForFunction(condition, arg, { timeout });
    return await value.jsonValue();
  } catch (error) {
    if (error.name !== "TimeoutError") throw error;
    throw new Error(message, { cause: error });
  }
}

// 表示は0.1秒刻み。更新を見つけるたびに画面を調べ、1秒分の減少を1回とする。
async function waitSecond(page, before) {
  const deadline = performance.now() + 3000;
  let remaining = before;
  do {
    remaining = await waitAfterStop(page, last => {
      const now = Number(document.querySelector('[role="timer"] b')?.textContent);
      return now > 0 && now < last && now;
    }, remaining, "録画停止後に残り時間が1秒分減りませんでした", deadline);
    await checkNoPlayback(page);
  } while (remaining > before - 1);
  return remaining;
}

async function checkActions(page, result) {
  const section = result.getByRole("region", { name: "練習の動画" });
  await button(section, save).waitFor();
  assert.equal(await button(section, save).isEnabled(), true);
  assert.ok(await button(section, discard).isEnabled(), "動画を破棄できません");
  assert.match(await section.innerText(), /途中まで.*録画だけを停止しました/);
  await checkNoPlayback(page);
  assert.equal(await result.locator("img, input, textarea, select, [contenteditable]").count(), 0);
  assert.deepEqual(await result.locator("a").allInnerTexts(), ["自主練に戻る"]);
  assert.deepEqual(await result.getByRole("button").allInnerTexts(), ["もう一度", "問題集を変える", save, discard]);
}

for (const [density, trigger] of [[1, "クリック"], [2, "Shift+Enter"]]) {
  test(`${density}倍の共有を${trigger}で停止し、入力を継続。結果の画面で保存・破棄し、目印の欠落と枠の移動前後を検査`,
    { timeout: 30000 }, t => checkRecording(t, trigger, density));
}

async function checkRecording(t, trigger, density) {
  const { page, check, decode } = await open(t, "record", density);
  await consent(page, check);
  await page.getByText("共有中・まだ録画していません").waitFor();
  await page.getByText("ここにお題が出ます").waitFor();
  const start = button(page, "この範囲で録画してスタート");
  const surface = page.getByRole("checkbox", { name: "打鍵部のタブかウィンドウを選びました" });
  assert.equal(await surface.isChecked(), false);
  await surface.check();
  assert.ok(await start.isDisabled());
  await surface.uncheck();
  await showFrame(page, "preview");
  const sample = page.locator(".recording-sample canvas");
  await sample.waitFor();
  assert.equal(await page.evaluate(inspect, { density }), "preview");
  assert.equal(await page.locator(".prompt-guide, .start-countdown, video").count(), 0);
  assert.ok(await start.isDisabled());
  await surface.check();
  await page.evaluate(() => { window.testSource.hideCorner = true; });
  await sample.waitFor({ state: "detached" });
  assert.ok(await start.isDisabled());
  await page.evaluate(() => { window.testSource.hideCorner = false; });
  await sample.waitFor();
  assert.equal(await page.evaluate(inspect, { density }), "preview");
  await check(1);
  await start.click();
  await page.locator(".start-countdown").waitFor();
  await showFrame(page, "countdown");
  await page.getByText("● 録画中", { exact: true }).waitFor();
  await check(1, { starts: 1 });
  await typeCorrect(page, 1);
  await showFrame(page, "moved");
  await page.waitForFunction(() => window.testSource.frames >= 12); // 欠落3枚に続き、従来どおり移動後9枚。
  const { missed, times, sizes } = await page.evaluate(() => {
    const { missed, times, sizes } = window.testSource;
    return { missed, times, sizes: [...sizes] };
  });
  assert.ok(missed > 0, "目印を隠した映像の不採用を確認できません");
  assert.deepEqual(sizes, density === 2 ? ["1720×1140", "1719×1139"] : ["854×564"]);
  assert.ok(times.length > 0);
  times.sort((a, b) => a - b);
  const mid = Math.floor(times.length / 2);
  const median = times.length % 2 ? times[mid] : (times[mid - 1] + times[mid]) / 2;
  t.diagnostic(`${density}倍の切り抜き ${times.length}件、Worker 往復の中央値 ${median.toFixed(1)} ms、最大 ${times.at(-1).toFixed(1)} ms`);
  assert.equal(await page.evaluate(() => window.testSource.track.readyState), "live");
  const timer = page.getByRole("timer").locator("b");
  const beforeStop = Number(await timer.innerText());
  await page.evaluate(selector => {
    const seen = window.testSource.playback = [];
    const observer = new MutationObserver(records => {
      for (const record of records) {
        const nodes = record.type === "attributes" ? [record.target] : record.addedNodes;
        for (const node of nodes) {
          if (!(node instanceof Element)) continue;
          const match = node.matches(selector) ? node : node.querySelector(selector);
          if (match) seen.push(match.tagName);
        }
      }
    });
    observer.observe(document, { childList: true, subtree: true, attributeFilter: ["open", "type"] });
  }, playbackControls);
  const stop = button(page, "録画だけ停止");
  assert.equal(await stop.getAttribute("aria-keyshortcuts"), "Shift+Enter");
  assert.equal(await stop.locator("kbd").innerText(), "Shift+Enter");
  if (trigger === "Shift+Enter") {
    await page.keyboard.press("Enter");
    assert.ok(await stop.isVisible());
    await page.keyboard.press("Shift+Enter");
  } else await stop.click();
  await page.getByText(/録画だけを停止しました/).waitFor();
  await checkNoPlayback(page);
  await waitAfterStop(page, () => {
    const { recorder, tracks } = window.testSource;
    return recorder?.state === "inactive" && [...tracks].every(track => track.readyState === "ended");
  }, null, "録画停止後も録画器、共有トラックまたはその複製が終了していません");
  const remaining = Number(await timer.innerText());
  assert.ok(remaining > 0 && remaining <= beforeStop && beforeStop < 30);
  const afterOneSecond = await waitSecond(page, remaining);
  await typeCorrect(page, 2);
  await waitSecond(page, afterOneSecond);
  await checkNoPlayback(page);
  const result = await finish(page, 2);
  await checkActions(page, result);
  await check(1, { starts: 1 });
  const [download] = await Promise.all([page.waitForEvent("download"), button(result, save).click()]);
  assert.match(download.suggestedFilename(), /^dakenbu-typing\.(mp4|webm)$/);
  const file = await readFile(await download.path());
  assert.ok(file.length, "空の動画です");
  assert.ok(download.url().startsWith(`blob:${origin}/`));
  const blobSize = () => page.evaluate(async url => {
    const response = await fetch(url).catch(() => null);
    return response && (await response.blob()).size;
  }, download.url());
  assert.equal(await blobSize(), file.length);
  await checkActions(page, result);
  await button(result, discard).click();
  await page.locator(".recording-result").waitFor({ state: "detached" });
  assert.equal(await blobSize(), null);
  assert.ok(await result.isVisible());
  await checkNoPlayback(page);
  await check(1, { starts: 1, files: 1 });

  const { stages, width, height } = await decode(file);
  assert.deepEqual(stages.filter((stage, i) => stage !== stages[i - 1]), ["countdown", "moved"]);
  t.diagnostic(`${download.suggestedFilename()} ${width}×${height}、${file.length} bytes、${stages.length} コマを検査`);
  await checkNoPlayback(page);
  await check(1, { starts: 1, files: 1 });
}

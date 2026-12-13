const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");

const png = Buffer.from(readFileSync(`${__dirname}/probe.png.base64`, "utf8"), "base64");
const hash = createHash("sha256").update(png).digest("hex");
const asset = `https://assets.p5stage.org/a/${hash}/probe.png`;

// ランナーが描画を通知した後、ダブルバッファのうち実際に描いた方を調べる。
async function sketch(page, width) {
  for (const frame of page.frames()) {
    if (frame.url() !== "about:srcdoc") continue;
    if (
      await frame.evaluate((w) => {
        const canvas = document.querySelector("canvas");
        return Boolean(window.p5 && canvas && (!w || canvas.width === w));
      }, width)
    )
      return frame;
  }
  throw new Error("p5.js の Canvas がありません");
}

class Challenge extends Error {}

async function navigate(page, url) {
  const response = await page.goto(url, { waitUntil: "domcontentloaded" });
  const summary = `${resource(url)} HTTP ${response.status()}`;
  if (response.headers()["cf-mitigated"] === "challenge")
    throw new Challenge(summary + " challenge");
  if (response.status() !== 200) throw new Error(summary);
}

async function check(page) {
  page.setDefaultTimeout(20_000);
  await navigate(page, "https://p5stage.org/");
  await page.locator('#hero-stage[data-state="running"]').waitFor();
  const hero = await sketch(page);
  const first = await hero.evaluate(() => window.frameCount);
  await hero.waitForFunction((start) => {
    if (!(window.frameCount > start)) return false;
    const canvas = document.querySelector("canvas");
    const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    const pixels = new Uint32Array(data.buffer);
    return pixels.some((pixel) => pixel !== pixels[0]);
  }, first);
  console.log("公式見本の描画とフレーム更新を確認");

  await navigate(page, "https://p5stage.org/edit");
  await page.locator('#run[data-generation="1"]').waitFor();
  await page.locator("#editor .view-lines").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Delete");
  await page.keyboard.insertText(
    "function setup(){pixelDensity(1); createCanvas(37,29); background(17,43,97); noLoop();}",
  );
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.locator('#run[data-generation]:not([data-generation="1"])').waitFor();
  const editor = await sketch(page, 37);
  const color = await editor.evaluate(() => [
    ...document.querySelector("canvas").getContext("2d").getImageData(0, 0, 1, 1).data,
  ]);
  assert.deepEqual(color, [17, 43, 97, 255]);
  console.log("未ログインでの編集と再実行を確認");

  // 実際のスケッチのオリジンから読み、CORS とデコード、画素の読み出しを確認する。
  const image = await editor.evaluate(async (url) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.src = url;
    await img.decode();
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.drawImage(img, 0, 0);
    return [img.naturalWidth, img.naturalHeight, ...ctx.getImageData(0, 0, 1, 1).data];
  }, asset);
  assert.deepEqual(image, [1, 1, 61, 245, 214, 255]);
  console.log("画像配信とスケッチからの画素読み出しを確認");
}

// 利用者の作品、画像、URL のクエリはログに載せない。
function resource(url) {
  const { origin, pathname } = new URL(url);
  if (url === asset) return "probe.png";
  if (origin === "https://p5stage.org" && pathname === "/") return "home";
  if (origin === "https://p5stage.org" && pathname === "/edit") return "editor";
  if (origin === "https://preview.p5stage.org" && pathname === "/runner/") return "runner";
  if (origin === "https://cdn.jsdelivr.net" && pathname.endsWith("/p5.min.js")) return "p5.js";
}

async function run() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    let challenge;
    page.on("response", (response) => {
      const name = resource(response.url());
      if (name && response.headers()["cf-mitigated"] === "challenge") {
        challenge = new Challenge(`${name} HTTP ${response.status()} challenge`);
      }
      if (name || (response.status() >= 400 && response.request().resourceType() === "script")) {
        console.log(
          name || "script",
          "HTTP",
          response.status(),
          response.headers()["cf-mitigated"] || "",
        );
      }
    });
    page.on("requestfailed", (request) => {
      const name = resource(request.url());
      if (name || request.resourceType() === "script")
        console.log(name || "script", "request failed", request.failure()?.errorText);
    });
    page.on("pageerror", (error) => console.log("page error", error.name));
    try {
      await check(page);
    } catch (error) {
      console.log(
        "document",
        await page
          .evaluate(() => ({
            ready: document.readyState,
            hero: !!document.querySelector("#hero-stage"),
            frames: document.querySelectorAll("iframe").length,
            editor: !!document.querySelector("#editor"),
          }))
          .catch(() => "unavailable"),
      );
      throw challenge || error;
    }
  } finally {
    await browser.close();
  }
}

module.exports = { check, asset, resource };
if (require.main === module)
  run().catch((error) => {
    console.error(error);
    process.exitCode = error instanceof Challenge ? 2 : 1;
  });

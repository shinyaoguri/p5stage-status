import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import { inspect, report } from "../scripts/http-check.mjs";

const web = "https://p5stage.org";
const preview = "https://preview.p5stage.org";
const editor = web + "/edit";
const runner = preview + "/runner/";
const js = web + "/_astro/edit.test.js";
const png =
  "https://assets.p5stage.org/a/8663ea37723367df90f2e5eb5bbc3b8c662713ab34829940578630604d508cc0/probe.png";
const html = (src) => [`<script type="module" src="${src}"></script>`, "text/html"];
const script = ["export default 1;", "text/javascript"];
const bytes = Buffer.from(readFileSync("scripts/probe.png.base64", "utf8"), "base64");
function fixture(overrides = {}) {
  const calls = [];
  const routes = {
    [editor]: html("/_astro/edit.test.js"),
    [runner]: html("/assets/runner-test.js"),
    [js]: script,
    [preview + "/assets/runner-test.js"]: script,
    [png]: [bytes, "image/png", { "access-control-allow-origin": "*" }],
    [web + "/api/auth/session"]: ['{"user":null}', "application/json"],
    [web + "/api/sketches/live"]: ['{"ids":[],"complete":true}', "application/json"],
    [web + "/explore"]: ['<h1 id="latest-heading">作品</h1>', "text/html"],
    ...overrides,
  };
  async function get(url, options) {
    calls.push(url);
    assert.equal(options.redirect, "error");
    const route = routes[url];
    const [body, type, headers, status] = typeof route === "function" ? route() : route;
    return new Response(body, { status, headers: { "content-type": type, ...headers } });
  }
  return { calls, run: () => inspect(get) };
}

test("正常時は8件だけを取得し、ライブが0件でも正常", async () => {
  const { calls, run } = fixture();
  assert.deepEqual(await run(), { failed: [], unknown: [] });
  assert.equal(calls.length, 8);
  assert.equal(new Set(calls).size, 8);
});

test("エラー HTML、内容の違う PNG、CORS 欠落、JSON の形の違いを検出する", async () => {
  for (const [url, response] of [
    [js, ["<html>error</html>", "text/html"]],
    [js, ["", "application/javascript"]],
    [png, [bytes, "image/png"]],
    [png, ["incorrect", "image/png", { "access-control-allow-origin": "*" }]],
    [web + "/explore", ["error", "text/html"]],
    [web + "/api/auth/session", ["{}", "application/json"]],
    [web + "/api/sketches/live", ['{"ids":[1],"complete":true}', "application/json"]],
    [runner, ["not found", "text/html", {}, 404]],
  ]) {
    const { run, calls } = fixture({ [url]: response });
    assert.equal((await run()).failed.length, 1, url);
    assert.equal(calls.filter((call) => call === url).length, 2);
    assert.ok(calls.length <= 10);
  }
});

test("HTML に混ざった外部の参照は取得しない", async () => {
  const { run, calls } = fixture({ [editor]: html("https://example.invalid/_astro/edit.test.js") });
  assert.equal((await run()).failed.length, 1);
  assert.equal(
    calls.some((url) => url.includes("example.invalid")),
    false,
  );
});

test("一時的な失敗は該当項目だけを再試行する。確認画面をサイト障害にしない", async () => {
  let retry = false;
  const { run, calls } = fixture({
    [web + "/explore"]: () => {
      if (retry) return ['<h1 id="latest-heading">作品</h1>', "text/html"];
      retry = true;
      throw new Error("timeout");
    },
    [runner]: ["challenge", "text/html", { "cf-mitigated": "challenge" }, 403],
  });
  const { failed, unknown } = await run();
  assert.equal(failed.length, 0);
  assert.equal(unknown.length, 1);
  assert.equal(calls.filter((url) => url === png).length, 1);
});

test("継続中の起票を重複させず、未確認では閉じず、成功後に専用の記録だけ閉じる", async () => {
  const issues = [{ number: 1, body: "Upptime", user: { login: "github-actions[bot]" } }];
  const writes = [];
  async function api(path, body) {
    if (!body) return issues;
    writes.push(path);
    if (path === "issues") {
      assert.deepEqual(body.labels, ["status"]);
      issues.push({ ...body, number: 42, user: { login: "github-actions[bot]" } });
      issues.unshift({ ...body, number: 2, user: { login: "other" } });
    } else assert.equal(body.state, "closed");
  }
  const send = (failed = [], unknown = []) => report(api, { failed, unknown }, "run/1");
  await send();
  await send(["画像配信"]);
  await send(["画像配信"]);
  await send([], ["画像配信"]);
  assert.deepEqual(writes, ["issues"]);
  await send();
  assert.deepEqual(writes, ["issues", "issues/42"]);
});

test("curl の応答は画像のバイト列と確認画面のヘッダーを保ち、リダイレクトを追わない", async () => {
  const { curlGet } = await import("../scripts/http-check.mjs");
  const run = async (binary, args) => {
    assert.equal(binary, "curl");
    assert.equal(args.at(-1), png);
    assert.ok(!args.includes("-L") && !args.includes("--location"));
    assert.ok(args.includes("--max-time"));
    return {
      stdout: bytes,
      stderr: Buffer.from('403\n{"cf-mitigated":["challenge"],"content-type":["image/png"]}'),
    };
  };
  const response = await curlGet(png, {}, run);
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("cf-mitigated"), "challenge");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
});

test("エディタの JavaScript が 4 MB を超えても、最後まで受け取る", async () => {
  const { curlGet } = await import("../scripts/http-check.mjs");
  const size = 6 * 1024 * 1024;
  const run = (_binary, _args, options) =>
    promisify(execFile)(
      process.execPath,
      ["-e", `process.stderr.write("200\\n{}"); process.stdout.write("x".repeat(${size}))`],
      options,
    );
  const response = await curlGet(js, {}, run);
  assert.equal((await response.arrayBuffer()).byteLength, size);
});

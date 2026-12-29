import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const web = "https://p5stage.org";
const fixture = Buffer.from(
  readFileSync(new URL("./probe.png.base64", import.meta.url), "utf8"),
  "base64",
);
const digest = createHash("sha256").update(fixture).digest("hex");
const image = `https://assets.p5stage.org/a/${digest}/probe.png`;

// Upptime と同じ libcurl を使う。本文 (PNG を含む) とヘッダーを別々に受け取る。
// リダイレクトは追わず、判定に必要な 403 等の応答もそのまま返す。
export async function curlGet(url, { signal }, run = promisify(execFile)) {
  const { stdout, stderr } = await run(
    "curl",
    [
      "--disable",
      "--silent",
      "--proto",
      "=https",
      "--max-time",
      "10",
      "--user-agent",
      "p5stage-status/1.0 (+https://status.p5stage.org/)",
      "--write-out",
      "%{stderr}%{response_code}\n%{header_json}",
      "--url",
      url,
    ],
    // エディタの JavaScript は 4 MB を超える。足りないと、開けているのに失敗と判定する
    { encoding: "buffer", maxBuffer: 32 * 1024 * 1024, signal },
  );
  const [code, ...lines] = stderr.toString().split("\n");
  const headers = new Headers();
  for (const [name, values] of Object.entries(JSON.parse(lines.join("\n")))) {
    for (const value of values) headers.append(name, value);
  }
  return new Response(stdout, { status: Number(code), headers });
}

class Challenge extends Error {}

function requireMatch(condition, message) {
  if (!condition) throw new Error(message);
}

async function read(get, url, mime) {
  const response = await get(url, { redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (response.headers.get("cf-mitigated") === "challenge")
    throw new Challenge("Cloudflare challenge");
  requireMatch(response.status === 200, `HTTP ${response.status}`);
  const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  requireMatch(mime.includes(type), "Content-Type mismatch");
  return response;
}

// ビルドごとに変わるファイル名を公開 HTML から取る。取得先は各画面と同じ配信元の入口だけ。
async function checkScript(get, page, pattern) {
  const html = await (await read(get, page, ["text/html"])).text();
  const paths = Array.from(
    html.matchAll(/<script\b[^>]*?\ssrc=["']([^"']+)["']/gi),
    (match) => match[1],
  );
  const path = paths.find((src) => pattern.test(src));
  requireMatch(path, "script reference missing");
  const body = await (
    await read(get, new URL(path, page).href, ["text/javascript", "application/javascript"])
  ).text();
  requireMatch(body.trim() && !body.trimStart().startsWith("<"), "empty or HTML script");
}

function checks(get) {
  const json = async (path) => (await read(get, web + path, ["application/json"])).json();
  return [
    ["エディタの JavaScript", () => checkScript(get, web + "/edit", /^\/_astro\/edit[\w.-]*\.js$/)],
    [
      "ランナーの JavaScript",
      () =>
        checkScript(get, "https://preview.p5stage.org/runner/", /^\/assets\/runner-[\w.-]+\.js$/),
    ],
    [
      "画像配信",
      async () => {
        const response = await read(get, image, ["image/png"]);
        requireMatch(response.headers.get("access-control-allow-origin") === "*", "CORS mismatch");
        requireMatch(fixture.equals(Buffer.from(await response.arrayBuffer())), "image mismatch");
      },
    ],
    [
      "未ログインのセッション",
      async () => {
        requireMatch((await json("/api/auth/session"))?.user === null, "unexpected session");
      },
    ],
    [
      "作品一覧",
      async () => {
        const html = await (await read(get, web + "/explore", ["text/html"])).text();
        requireMatch(html.includes('id="latest-heading"'), "heading missing");
      },
    ],
    [
      "ライブ一覧 API",
      async () => {
        const { ids, complete } = await json("/api/sketches/live");
        requireMatch(
          Array.isArray(ids) &&
            ids.every((id) => typeof id === "string") &&
            typeof complete === "boolean",
          "invalid live list",
        );
      },
    ],
  ];
}

export async function inspect(get = curlGet) {
  const failed = [],
    unknown = [];
  for (const [name, check] of checks(get)) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await check();
        console.log(name, "OK");
        break;
      } catch (error) {
        // JSON の構文エラーなどに含まれる応答本文はログに出さない。
        console.log(
          name,
          attempt,
          error.constructor === Error && !error.cmd ? error.message : error.name,
        );
        if (error instanceof Challenge) {
          console.warn(`::warning::${name} を確認できませんでした (Cloudflare)`);
          unknown.push(name);
          break;
        }
        if (attempt === 2) failed.push(name);
      }
    }
  }
  return { failed, unknown };
}

const marker = "<!-- p5stage-http-detail -->";
const signature = "\n\n---\n<sub>🤖 Assisted by Codex (GPT-6)</sub>";

export async function report(api, { failed, unknown }, link) {
  const open = await api("issues?state=open&labels=status&per_page=100");
  const issue = open.find(
    (item) => item.user.login === "github-actions[bot]" && item.body?.startsWith(marker),
  );
  if (failed.length) {
    const title = `配信内容の確認に失敗しています（${failed.join("、")}）`;
    if (issue?.title === title) return;
    const body =
      marker +
      "\n再試行でも期待する応答を確認できませんでした。" +
      `\n\n[実行ログ](${link})` +
      signature;
    if (issue) await api(`issues/${issue.number}`, { title, body });
    else await api("issues", { title, body, labels: ["status"] });
  } else if (issue && !unknown.length) {
    await api(`issues/${issue.number}`, {
      state: "closed",
      body: issue.body.replace(signature, "") + `\n\n[復旧を確認しました](${link})` + signature,
    });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_REPOSITORY, GH_TOKEN, GITHUB_RUN_ID, GITHUB_OUTPUT, RESULT } = process.env;
  if (process.argv[2] === "report") {
    await report(
      async (path, body) => {
        const response = await fetch(`https://api.github.com/repos/${GITHUB_REPOSITORY}/${path}`, {
          method: !body ? "GET" : path === "issues" ? "POST" : "PATCH",
          headers: { Authorization: `Bearer ${GH_TOKEN}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(20_000),
        });
        if (!response.ok) throw new Error(`Issue API HTTP ${response.status}`);
        return response.json();
      },
      JSON.parse(RESULT),
      `https://github.com/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`,
    );
  } else {
    const result = await inspect();
    if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `result=${JSON.stringify(result)}\n`);
    else if (result.failed.length || result.unknown.length) process.exitCode = 1;
  }
}

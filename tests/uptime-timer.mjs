import assert from "node:assert/strict";
import { test } from "node:test";
import { tick } from "../scripts/uptime-timer.mjs";

const now = Date.parse("2026-12-12T12:00:00Z");
const ago = (seconds) => new Date(now - seconds * 1000).toISOString();

function fixture({
  elapsed = 180,
  last = 300,
  status = "completed",
  fail = false,
  browserAge = 100,
  browserStatus = "completed",
} = {}) {
  const sent = [];
  async function api(path, body) {
    if (path === "runs/123") return { created_at: ago(elapsed) };
    if (path === "workflows/uptime.yml/runs?branch=master&per_page=1") {
      return { workflow_runs: [{ created_at: ago(last), status }] };
    }
    if (path === "workflows/browser.yml/runs?branch=master&per_page=1") {
      return {
        workflow_runs:
          browserAge === null ? [] : [{ created_at: ago(browserAge), status: browserStatus }],
      };
    }
    assert.deepEqual(body, { ref: "master" });
    sent.push(path);
    if (fail && path === "workflows/uptime.yml/dispatches") throw new Error("503");
  }
  return { run: () => tick(api, "123", now), sent };
}

const next = "workflows/uptime-timer.yml/dispatches";
const uptime = "workflows/uptime.yml/dispatches";

test("3 分待機後に次のタイマーと監視を一回ずつ起動する", async () => {
  const { run, sent } = fixture();
  await run();
  assert.deepEqual(sent, [next, uptime]);
});

test("待機タイマーが消えても連鎖を続けない", async () => {
  const { run, sent } = fixture({ elapsed: 1 });
  await assert.rejects(run, /wait timer/);
  assert.deepEqual(sent, []);
});

test("別経路から起動したばかりか実行中なら次のタイマーだけ起動する", async () => {
  for (const params of [{ last: 60 }, { status: "queued" }, { status: "in_progress" }]) {
    const { run, sent } = fixture(params);
    await run();
    assert.deepEqual(sent, [next]);
  }
});

test("監視の起動に失敗しても次の待機は残し、失敗を報告する", async () => {
  const { run, sent } = fixture({ fail: true });
  await assert.rejects(run, /503/);
  assert.deepEqual(sent, [next, uptime]);
});

const browser = "workflows/browser.yml/dispatches";
test("HTTP が実行中でも 15 分経ったブラウザ監視は起動する", async () => {
  const { run, sent } = fixture({ status: "in_progress", browserAge: 900 });
  await run();
  assert.deepEqual(sent, [next, browser]);
});

test("ブラウザ監視の直前と実行中は重複起動しない", async () => {
  for (const params of [{ browserAge: 899 }, { browserAge: 950, browserStatus: "queued" }]) {
    const { run, sent } = fixture(params);
    await run();
    assert.deepEqual(sent, [next, uptime]);
  }
});

test("初回起動と片方の API 障害で、もう片方の監視を妨げない", async () => {
  const { run, sent } = fixture({ browserAge: null, fail: true });
  await assert.rejects(run, /503/);
  assert.deepEqual(sent, [next, uptime, browser]);
});

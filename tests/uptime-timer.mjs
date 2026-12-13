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
  timerFail = false,
  number = 54,
  event = "workflow_dispatch",
} = {}) {
  const sent = [];
  async function api(path, body) {
    if (path === "runs/123") return { created_at: ago(elapsed), run_number: number, event };
    if (path === "workflows/uptime.yml/runs?branch=master&per_page=1") {
      return { workflow_runs: [{ created_at: ago(last), status }] };
    }
    assert.deepEqual(body, { ref: "master" });
    sent.push(path);
    if (timerFail && path === next) throw new Error("422");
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

test("5回ごとと監視設定の push 時に詳細確認する", async () => {
  for (const number of [54, 55, 56, 57, 58, 59, 60]) {
    const { run, sent } = fixture({ number, status: "in_progress" });
    assert.equal(await run(), number === 55 || number === 60);
    assert.deepEqual(sent, [next]);
  }
  assert.equal(await fixture({ event: "push" }).run(), true);
});

test("次の予約が422でも今回の監視は起動し、予約エラーは隠さない", async () => {
  const { run, sent } = fixture({ timerFail: true });
  await assert.rejects(run, /422/);
  assert.deepEqual(sent, [next, uptime]);
});

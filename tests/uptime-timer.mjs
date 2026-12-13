import assert from "node:assert/strict";
import { test } from "node:test";
import { tick } from "../scripts/uptime-timer.mjs";

const now = Date.parse("2026-12-12T12:00:00Z");
const ago = (seconds) => new Date(now - seconds * 1000).toISOString();

function fixture({ elapsed = 180, last = 300, status = "completed", fail = false } = {}) {
  const sent = [];
  const timers = [];
  async function api(path, body) {
    if (path === "runs/123") return { created_at: ago(elapsed) };
    if (path === "workflows/uptime.yml/runs?branch=master&per_page=1") {
      return { workflow_runs: [{ created_at: ago(last), status }] };
    }
    if (path === next) timers.push(body);
    else assert.deepEqual(body, { ref: "master" });
    sent.push(path);
    if (fail && path === "workflows/uptime.yml/dispatches") throw new Error("503");
  }
  return { run: (due) => tick(api, "123", now, due), sent, timers };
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

test("詳細確認は初回と15分の期限でだけ行い、次回の時刻を既存の起動指示で引き継ぐ", async () => {
  for (const [due, expected] of [
    [0, true],
    [now + 1, false],
    [now, true],
    [now - 1, true],
  ]) {
    const { run, timers, sent } = fixture({ status: "in_progress" });
    assert.equal(await run(due), expected);
    assert.deepEqual(sent, [next]);
    assert.deepEqual(timers, [
      { ref: "master", inputs: { detail_after: expected ? now + 900_000 : due } },
    ]);
  }
});

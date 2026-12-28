require "minitest/autorun"
require "tmpdir"
require "fileutils"
require_relative "../scripts/status"

class SnapshotTest < Minitest::Test
  def setup
    @at = "2026-12-13T03:00:00Z"
    @issue = { "number"=>3, "title"=>"障害", "state"=>"open", "created_at"=>@at,
               "updated_at"=>@at, "comments"=>1, "body"=>"詳細",
               "labels"=>[{"name"=>"status"}, {"name"=>"p5stage"}] }
    @summary = JSON.parse(File.read("history/summary.json"))
    @calls = []
  end

  def build(issues = [], previous = {})
    Snapshot.generate(@at, @summary, previous, published_at: Time.iso8601(@at)) do |path|
      @calls << path
      if path == "issues/3/comments"
        [{"body"=>"確認中", "created_at"=>@at, "user"=>{"login"=>"bot"}}]
      elsif path.include?("labels=status")
        issues
      else
        []
      end
    end
  end

  def test_current_status_comes_from_history
    current = YAML.safe_load(File.read("history/p5stage.yml"), permitted_classes: [Time]).fetch("status")
    @summary.first["status"] = current == "down" ? "up" : "down"
    data = build
    assert_equal @at, data["checkedAt"]
    assert_equal @summary.size, data["sites"].length
    assert_equal current, data["sites"].first["status"]
    assert_equal @summary.first["uptimeWeek"], data["sites"].first["uptimeWeek"]
    assert_equal 3, @calls.size
  end

  def test_issue_comments_only_when_changed
    data = build([@issue, @issue.merge("pull_request"=>{})])
    assert_equal 1, data["issues"].size
    assert_equal "確認中", data["issues"].first["comments"].first["body"]
    assert_equal ["p5stage"], data["issues"].first["sites"]
    assert_equal "down", data["sites"].first["daily"]["2026-12-13"]
    @calls.clear
    assert_equal data, build([@issue], data)
    assert_equal 3, @calls.size
    @issue["updated_at"] = "2026-12-13T03:01:00Z"
    build([@issue],data)
    assert_equal 7, @calls.size
  end

  def test_false_alarm_restores_days_but_keeps_real_incidents
    @at = "2026-12-13T03:00:00Z"
    alarm = @issue.merge("number"=>4, "state"=>"closed", "comments"=>0,
                         "created_at"=>"2026-12-10T03:00:00Z", "closed_at"=>"2026-12-12T03:00:00Z",
                         "labels"=>[{"name"=>"false-alarm"}, {"name"=>"p5stage"}])
    real = @issue.merge("state"=>"closed", "comments"=>0,
                        "created_at"=>"2026-12-11T01:00:00Z", "closed_at"=>"2026-12-11T02:00:00Z")
    days = %w[2026-12-09 2026-12-10 2026-12-11 2026-12-12].to_h { |day| [day, "down"] }
    previous = { "sites"=>[{ "slug"=>"p5stage", "daily"=>days }, { "slug"=>"editor", "daily"=>days }] }
    data = Snapshot.generate(@at, @summary, previous, published_at: Time.iso8601(@at)) do |path|
      { "status"=>[real], "false-alarm"=>[alarm] }.fetch(path[/labels=(.+)/, 1], [])
    end
    daily = data["sites"].to_h { |site| [site["slug"], site["daily"]] }
    assert_equal %w[down up down up], daily["p5stage"].values_at(*days.keys)
    assert_equal days, daily["editor"].slice(*days.keys)
    assert_equal [3], data["issues"].map { |item| item["number"] }
  end

  # Issue が残っていない誤報は、本文に期間を書いた Issue で取り消す。
  def test_false_alarm_can_state_its_period
    alarm = @issue.merge("state"=>"closed", "created_at"=>@at, "closed_at"=>@at,
                         "body"=>"start: 2026-12-10T03:00:00Z\nend: 2026-12-11T03:00:00Z\n\n詳細")
    days = %w[2026-12-09 2026-12-10 2026-12-11 2026-12-12 2026-12-13].to_h { |day| [day, "down"] }
    assert_equal %w[down up up down down], Snapshot.forgive(days, [alarm], Time.iso8601(@at)).values
  end

  def test_maintenance
    issue = @issue.merge("body"=>"<!--\nstart: 2026-12-14T01:00:00Z\nend: 2026-12-14T02:00:00Z\n-->\n予定","comments"=>0)
    record = Snapshot.issue(issue,"maintenance",[],nil)
    assert_equal "2026-12-14T01:00:00Z", record["start"]
    assert_equal "予定", record["body"]
  end

  def test_missing_and_invalid_data
    @summary.pop
    assert_raises(RuntimeError) { build }
    @at = "invalid"
    assert_raises(ArgumentError) { build }
  end
end

# 監視は 12:00 から 4 分ごと。Issue は実行の途中で開閉され、実行はその 15 秒後に終わる。
class RecheckTest < Minitest::Test
  def at(minute, second = 0) = Time.utc(2026, 12, 28, 12, minute, second).iso8601

  def snapshot(slug, minute, failed:, state: "up", previous: {})
    issue = { "number"=>58, "title"=>"🛑 #{slug} is down", "state"=>failed.end ? "closed" : "open",
              "created_at"=>at(failed.begin), "closed_at"=>failed.end && at(failed.end),
              "updated_at"=>at(failed.begin), "comments"=>0, "body"=>"",
              "labels"=>[{ "name"=>"status" }, { "name"=>slug }] }
    runs = 0.step(minute, 4).map { |start| { "updated_at"=>at(start, 15) } }
    @dismissed = []
    @calls = []
    Dir.mktmpdir do |dir|
      FileUtils.cp_r([".upptimerc.yml", "history"], dir)
      File.write("#{dir}/history/#{slug}.yml", "status: #{state}\nresponseTime: 23\n")
      Dir.chdir(dir) do
        summary = JSON.parse(File.read("history/summary.json"))
        data = Snapshot.generate(at(minute, 15), summary, previous, published_at: Time.iso8601(at(minute + 3)),
                                 dismiss: ->(item) { @dismissed << item["number"] }) do |path|
          @calls << path
          if path.include?("labels=status") then [issue]
          elsif path.include?("uptime.yml/runs") then [{ "workflow_runs"=>runs }]
          elsif path.include?("/runs") then [{ "workflow_runs"=>[] }]
          else []
          end
        end
        site = data["sites"].find { |item| item["slug"] == slug }
        return [data, [site["status"], site["daily"]["2026-12-28"], data["issues"].map { |item| item["number"] }]]
      end
    end
  end

  def test_cdn_failure_in_a_single_run_is_never_recorded
    first, shown = snapshot("p5js", 4, failed: 4.., state: "down")
    assert_equal ["up", "up", []], shown
    assert_empty @dismissed
    _, shown = snapshot("p5js", 8, failed: 4..8, previous: first)
    assert_equal ["up", "up", []], shown
    assert_equal [58], @dismissed
  end

  def test_cdn_failure_in_two_runs_is_an_incident_from_the_first_failure
    first, = snapshot("p5js", 4, failed: 4.., state: "down")
    second, shown = snapshot("p5js", 8, failed: 4.., state: "down", previous: first)
    assert_equal ["down", "down", [58]], shown
    assert_equal at(4), second["issues"].first["created_at"]
    _, shown = snapshot("p5js", 12, failed: 4..12, previous: second)
    assert_equal ["up", "down", [58]], shown
    assert_empty @dismissed
  end

  # 実行の履歴が消えた後に、古い障害を誤報に替えない。
  def test_old_incidents_are_kept
    old = { "created_at"=>"2026-12-27T12:00:00Z", "closed_at"=>"2026-12-27T12:04:00Z", "labels"=>[{ "name"=>"p5js" }] }
    assert_empty Snapshot.unconfirmed([old], Time.iso8601(at(1))) { flunk }
  end

  def test_other_sites_are_recorded_at_the_first_failure
    _, shown = snapshot("sketch-runner", 4, failed: 4.., state: "down")
    assert_equal ["down", "down", [58]], shown
    snapshot("sketch-runner", 8, failed: 4..8)
    assert_empty @dismissed
    refute(@calls.any? { |path| path.include?("/runs") })
  end
end

class DailyHistoryTest < Minitest::Test
  def test_days_in_japan_keep_the_worst_observation_and_expire
    days = { "2026-09-15"=>"down", "2026-09-16"=>"up", "2026-12-13"=>"degraded" }
    at = Time.iso8601("2026-12-13T15:00:00Z")
    result = Snapshot.daily(at, "up", days, [])
    assert_equal({ "2026-09-16"=>"up", "2026-12-13"=>"degraded", "2026-12-14"=>"up" }, result)
    assert_equal "down", Snapshot.daily(at, "down", result, [])["2026-12-14"]
    result["2026-12-14"] = "degraded"
    assert_equal "degraded", Snapshot.daily(at, "up", result, [])["2026-12-14"]
  end

  def test_incidents_fill_only_affected_days_and_exclude_midnight_end
    at = Time.iso8601("2026-12-14T03:00:00Z")
    issue = { "created_at"=>"2026-12-11T14:50:00Z", "closed_at"=>"2026-12-12T15:00:00Z",
              "title"=>"⚠️ GitHub has degraded performance" }
    days = Snapshot.daily(at, "up", {}, [issue])
    assert_equal({ "2026-12-11"=>"degraded", "2026-12-12"=>"degraded", "2026-12-14"=>"up" }, days)
    outage = issue.merge("title"=>"停止", "closed_at"=>nil)
    assert_equal "down", Snapshot.daily(at, "up", {}, [outage, issue])["2026-12-14"]
  end
end

class MonitoringGapsTest < Minitest::Test
  def snapshot(checked, previous = {}, published = checked)
    summary = JSON.parse(File.read("history/summary.json"))
    Snapshot.generate(checked, summary, previous, published_at: Time.iso8601(published)) { [] }
  end

  def test_first_observation_and_unchanged_or_delayed_results
    start = "2026-12-15T11:34:29Z"
    initial = snapshot(start)
    assert_equal [], initial.fetch("monitoringGaps")
    assert_equal initial, snapshot(start, initial, "2026-12-15T11:49:28Z")
    stale = snapshot(start, initial, "2026-12-15T11:49:29Z")
    assert_equal [{"start"=>"2026-12-15T11:49:29Z", "end"=>nil}], stale["monitoringGaps"]
    # 古い確認結果が途中で遅れて届いても、新鮮な結果が出るまで同じ空白。
    late = snapshot("2026-12-15T12:52:59Z", stale, "2026-12-15T16:48:36Z")
    assert_equal stale["monitoringGaps"], late["monitoringGaps"]
    restored = snapshot("2026-12-15T16:48:53Z", late, "2026-12-15T16:51:55Z")
    assert_equal [{"start"=>"2026-12-15T11:49:29Z", "end"=>"2026-12-15T16:51:55Z"}],
                 restored["monitoringGaps"]
    assert_equal restored, snapshot("2026-12-15T16:48:53Z", restored, "2026-12-15T16:55:00Z")
    assert_raises(RuntimeError) { snapshot(start, restored) }
  end

  def test_only_nonempty_intervals_are_saved_when_publishing_within_the_same_second
    initial = snapshot("2026-12-15T11:00:00Z")
    result = snapshot("2026-12-15T11:12:00Z", initial, "2026-12-15T11:15:00.500Z")
    assert_empty result.fetch("monitoringGaps")
  end

  def test_history_replay_and_next_publication
    history = [
      ["2026-12-15T11:37:30Z", "2026-12-15T11:34:29Z"],
      ["2026-12-15T16:48:36Z", "2026-12-15T12:52:59Z"],
      ["2026-12-15T16:51:55Z", "2026-12-15T16:48:53Z"]
    ].map { |published, checked| "#{Time.iso8601(published).to_i} chore(status): 監視結果を公開する #{checked} [skip ci]" }
    gaps = Snapshot.replay(history)
    previous = { "checkedAt"=>"2026-12-15T16:48:53Z", "monitoringGaps"=>gaps }
    result = snapshot("2026-12-15T17:12:00Z", previous, "2026-12-15T17:15:00Z")
    assert_equal [
      {"start"=>"2026-12-15T11:49:29Z", "end"=>"2026-12-15T16:51:55Z"},
      {"start"=>"2026-12-15T17:03:53Z", "end"=>"2026-12-15T17:15:00Z"}
    ], result.fetch("monitoringGaps")
  end

  def test_expire_only_gaps_that_end_before_or_at_jst_midnight
    now = "2026-12-13T15:00:00Z"
    previous = { "checkedAt"=>now, "monitoringGaps"=>[
      {"start"=>"2026-09-15T12:00:00Z", "end"=>"2026-09-15T15:00:00Z"},
      {"start"=>"2026-09-15T23:00:00Z", "end"=>"2026-09-16T00:00:00Z"}
    ] }
    assert_equal [previous["monitoringGaps"].last], snapshot(now, previous)["monitoringGaps"]
  end
end

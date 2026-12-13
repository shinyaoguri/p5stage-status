require "minitest/autorun"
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
    Snapshot.generate(@at, @summary, previous) do |path|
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
    assert_equal 2, @calls.size
  end

  def test_issue_comments_only_when_changed
    data = build([@issue, @issue.merge("pull_request"=>{})])
    assert_equal 1, data["issues"].size
    assert_equal "確認中", data["issues"].first["comments"].first["body"]
    assert_equal ["p5stage"], data["issues"].first["sites"]
    @calls.clear
    assert_equal data, build([@issue], data)
    assert_equal 2, @calls.size
    @issue["updated_at"] = "2026-12-13T03:01:00Z"
    build([@issue],data)
    assert_equal 5, @calls.size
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

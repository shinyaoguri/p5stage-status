# frozen_string_literal: true
require "json"
require "yaml"
require "time"
require "open3"

module Snapshot
  module_function

  def github(path)
    separator = path.include?("?") ? "&" : "?"
    url = "repos/#{ENV.fetch('GITHUB_REPOSITORY')}/#{path}#{separator}per_page=100"
    output, status = Open3.capture2("gh", "api", "--paginate", "--slurp", url)
    raise "GitHub API failed: #{path}" unless status.success?
    JSON.parse(output).flatten(1)
  end

  def issue(item, kind, slugs, cached)
    record = item.slice("number", "title", "state", "created_at", "updated_at", "closed_at")
    record["kind"] = kind
    record["sites"] = label_names(item) & slugs
    body = item["body"].to_s
    record.merge!(period(body)) if kind == "maintenance"
    record["body"] = body.gsub(/<!--.*?-->/m, "").strip
    record["comments"] =
      if item.fetch("comments").zero?
        []
      elsif cached && cached["updated_at"] == item["updated_at"] && cached["comments"].size == item["comments"]
        cached["comments"]
      else
        yield("issues/#{item.fetch('number')}/comments").map do |comment|
          { "author"=>comment.dig("user","login"), "created_at"=>comment.fetch("created_at"),
            "body"=>comment["body"].to_s }
        end
      end
    record
  end

  # 本文の start: と end: に書いた期間。
  def period(body)
    %w[start end].each_with_object({}) do |key, times|
      text = body.to_s[/^#{key}:\s*([^\s]+)/, 1]
      times[key] = Time.iso8601(text).utc.iso8601 if text && text.match?(/\A\d{4}-/)
    rescue ArgumentError
      # 不正な日時でも他の障害記録は配信する。
      next
    end
  end

  # 外部の CDN は、監視を動かすランナーのアクセス元だけを断ることがある (#59)。Upptime の再試行は同じランナーから
  # なので避けられない。ここに挙げた監視先は、次の実行 (別のランナー) でも失敗したときだけ障害とする。
  RECHECK = %w[p5js].freeze
  # Upptime が監視先を確かめるワークフロー。同時には 1 本しか動かない。
  CHECKS = %w[uptime response-time setup].freeze
  DAY = 24 * 60 * 60

  # 失敗した実行が 1 回以下の障害。Issue は実行の途中で開閉されるので、開いてから閉じるまでに終わった実行の数が
  # 失敗した回数になる。実行の履歴はいずれ消えるので、直近 1 日に始まった障害だけを数える。
  def unconfirmed(issues, time)
    recent = issues.select do |item|
      (label_names(item) & RECHECK).any? && Time.iso8601(item.fetch("created_at")) > time - DAY
    end
    return [] if recent.empty?
    since = (time - DAY - 60 * 60).utc.strftime("%Y-%m-%dT%H:%M:%SZ")
    finished = CHECKS.flat_map do |name|
      yield("actions/workflows/#{name}.yml/runs?branch=master&status=success&created=%3E%3D#{since}")
        .flat_map { |page| page.fetch("workflow_runs") }
    end
    finished.map! { |run| Time.iso8601(run.fetch("updated_at")) }
    recent.select do |item|
      span = Time.iso8601(item.fetch("created_at"))..(item["closed_at"] && Time.iso8601(item["closed_at"]))
      finished.count { |at| span.cover?(at) } <= 1
    end
  end

  def label_names(item) = item.fetch("labels").map { |label| label.fetch("name") }

  # 誤報として記録から外す。失敗しても監視結果の公開は止めず、次の公開で再び試す。
  def dismiss(item)
    labels = label_names(item) - ["status"] | ["false-alarm"]
    url = "repos/#{ENV.fetch('GITHUB_REPOSITORY')}/issues/#{item.fetch('number')}/labels"
    _, status = Open3.capture2("gh", "api", "--method", "PUT", url, "--input", "-",
                               stdin_data: JSON.generate("labels"=>labels))
    puts status.success? ? "Dismissed ##{item['number']}" : "::warning::##{item['number']} を誤報に替えられませんでした"
  end

  # 日本時間の暦日ごとに最も悪い観測結果を残す。観測がない日は補完しない。
  def daily(time, state, previous, incidents)
    today = time.getlocal("+09:00").to_date
    first = today - 89
    days = previous.select { |date, _| date.between?(first.iso8601, today.iso8601) }
    severity = %w[up degraded down]
    record = lambda do |date, value|
      key = date.iso8601
      days[key] = [days[key], value].compact.max_by { |item| severity.index(item) }
    end
    record.call(today, state)
    # 監視の合間に復旧した障害も反映する。終了時刻は区間に含めない。
    incidents.each do |issue|
      impact = issue["title"].include?("has degraded performance") ? "degraded" : "down"
      dates(issue, first, today) { |date| record.call(date, impact) }
    end
    days
  end

  # 障害の期間に重なる日本時間の日。
  def dates(issue, first, today, &block)
    start = Time.iso8601(issue.fetch("created_at")).getlocal("+09:00").to_date
    finish = issue["closed_at"] ? (Time.iso8601(issue["closed_at"]) - 0.001).getlocal("+09:00").to_date : today
    [start, first].max.upto([finish, today].min, &block)
  end

  # 誤報の期間の日を正常に戻す。期間は本文に書いてあればそれを、無ければ Issue の開閉を使う。同じ日の本物の障害は、この後に daily が Issue から記録し直す。
  def forgive(days, alarms, time)
    today = time.getlocal("+09:00").to_date
    days = days.dup
    alarms.each do |issue|
      span = period(issue["body"])
      issue = issue.merge("created_at"=>span["start"], "closed_at"=>span["end"]) if span.size == 2
      dates(issue, today - 89, today) { |date| days[date.iso8601] = "up" if days.key?(date.iso8601) }
    end
    days
  end

  # 確認から15分で表示が「不明」になる。古い結果の再公開は復旧に数えない。
  EXPIRY = 15 * 60

  def record_gap(gaps, previous_check, checked, published)
    start = (previous_check || checked) + EXPIRY
    fresh = checked + EXPIRY > published
    if gaps.empty? || gaps.last["end"]
      return if published < start || (published == start && fresh)
      gaps << { "start"=>start.utc.iso8601, "end"=>nil }
    end
    gaps.last["end"] = published.utc.iso8601 if fresh
  end

  # 初回のみ、公開コミットの日時と件名にある最終確認時刻から復元する。
  def replay(history)
    gaps = []
    previous = nil
    history.each do |line|
      match = line.match(/^(\d+) chore\(status\): 監視結果を公開する (\S+)/)
      next unless match
      checked = Time.iso8601(match[2])
      record_gap(gaps, previous, checked, Time.at(match[1].to_i))
      previous = checked
    end
    gaps
  end

  def generate(checked_at, summary, previous, published_at: nil, dismiss: nil, &api)
    time = Time.iso8601(checked_at)
    last_check = previous["checkedAt"] && Time.iso8601(previous["checkedAt"])
    raise "Refusing an older result" if last_check && last_check > time
    slugs = YAML.safe_load(File.read(".upptimerc.yml")).fetch("sites").map { |site| site.fetch("slug") }
    raise "Missing sites" if slugs.empty? || slugs.sort != summary.map { |s| s.fetch("slug") }.sort
    found = %w[status maintenance].to_h do |kind|
      [kind, api.call("issues?state=all&labels=#{kind}").reject { |item| item["pull_request"] }]
    end
    pending = unconfirmed(found["status"], time, &api)
    found["status"] -= pending
    pending.each { |item| dismiss&.call(item) if item["closed_at"] }
    waiting = pending.reject { |item| item["closed_at"] }.flat_map { |item| label_names(item) }
    sites = summary.map do |row|
      slug = row.fetch("slug")
      raise "Invalid slug" unless slug.match?(/\A[a-z0-9-]+\z/)
      # summary は日次の集計。現在の状態は Upptime が変化時に書く個別の履歴から取る。
      latest = YAML.safe_load(File.read("history/#{slug}.yml"), permitted_classes: [Time])
      state = latest.fetch("status")
      raise "Invalid state for #{slug}" unless %w[up down degraded].include?(state)
      state = "up" if waiting.include?(slug)
      metrics = row.select { |key, _| key.match?(/\A(time|uptime)(Day|Week|Month|Year)?\z/) }
      row.slice("name","slug").merge(metrics, "status"=>state, "responseTime"=>latest.fetch("responseTime"))
    end

    saved = previous.fetch("issues", []).to_h { |record| [record["number"], record] }
    issues = found.flat_map do |kind, items|
      items.map { |item| issue(item, kind, slugs, saved[item["number"]], &api) }
    end
    issues.uniq! { |item| item["number"] }
    alarms = api.call("issues?state=closed&labels=false-alarm").reject { |item| item["pull_request"] }
    prior = previous.fetch("sites", []).to_h { |site| [site["slug"], site.fetch("daily", {})] }
    sites.each do |site|
      slug = site.fetch("slug")
      incidents = issues.select { |item| item["kind"] == "status" && item["sites"].include?(slug) }
      mine = alarms.select { |item| label_names(item).include?(slug) }
      past = forgive(prior.fetch(slug, {}), mine, time)
      site["daily"] = daily(time, site.fetch("status"), past, incidents)
    end
    published_at = Time.at((published_at || Time.now).to_i)
    gaps = previous.fetch("monitoringGaps", []).map(&:dup)
    record_gap(gaps, last_check, time, published_at)
    first = published_at.getlocal("+09:00").to_date - 89
    cutoff = Time.iso8601("#{first}T00:00:00+09:00")
    gaps.reject! { |gap| gap["end"] && Time.iso8601(gap["end"]) <= cutoff }
    { "checkedAt"=>time.utc.iso8601, "sites"=>sites, "issues"=>issues, "monitoringGaps"=>gaps }
  end
end

if __FILE__ == $PROGRAM_NAME
  path = ARGV.fetch(0)
  previous = File.exist?(path) ? JSON.parse(File.read(path)) : {}
  if previous["checkedAt"] && !previous.key?("monitoringGaps")
    dir = File.dirname(path)
    log, status = Open3.capture2("git", "-C", dir, "log", "--reverse", "--format=%ct %s", "--", "status.json")
    raise "Failed to read status history" unless status.success?
    previous["monitoringGaps"] = Snapshot.replay(log.each_line)
  end
  summary = JSON.parse(File.read("history/summary.json"))
  data = Snapshot.generate(ENV.fetch("CHECKED_AT"), summary, previous,
                           dismiss: Snapshot.method(:dismiss), &Snapshot.method(:github))
  File.write(path, JSON.generate(data) + "\n")
  puts "Snapshot #{data['checkedAt']} (#{data['sites'].size} sites, #{data['issues'].size} records)"
end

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
    record["sites"] = item.fetch("labels").map { |label| label.fetch("name") } & slugs
    body = item["body"].to_s
    if kind == "maintenance"
      %w[start end].each do |key|
        text = body[/^#{key}:\s*([^\s]+)/, 1]
        record[key] = Time.iso8601(text).utc.iso8601 if text && text.match?(/\A\d{4}-/)
      rescue ArgumentError
        # 不正な予定日時でも他の障害記録は配信する。
        next
      end
    end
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

  def generate(checked_at, summary, previous, &api)
    time = Time.iso8601(checked_at)
    raise "Refusing an older result" if previous["checkedAt"] && Time.iso8601(previous["checkedAt"]) > time
    slugs = YAML.safe_load(File.read(".upptimerc.yml")).fetch("sites").map { |site| site.fetch("slug") }
    raise "Missing sites" if slugs.empty? || slugs.sort != summary.map { |s| s.fetch("slug") }.sort
    sites = summary.map do |row|
      slug = row.fetch("slug")
      raise "Invalid slug" unless slug.match?(/\A[a-z0-9-]+\z/)
      # summary は日次の集計。現在の状態は Upptime が変化時に書く個別の履歴から取る。
      latest = YAML.safe_load(File.read("history/#{slug}.yml"), permitted_classes: [Time])
      state = latest.fetch("status")
      raise "Invalid state for #{slug}" unless %w[up down degraded].include?(state)
      metrics = row.select { |key, _| key.match?(/\A(time|uptime)(Day|Week|Month|Year)?\z/) }
      row.slice("name","slug").merge(metrics, "status"=>state, "responseTime"=>latest.fetch("responseTime"))
    end

    saved = previous.fetch("issues", []).to_h { |record| [record["number"], record] }
    issues = %w[status maintenance].flat_map do |kind|
      api.call("issues?state=all&labels=#{kind}").reject { |item| item["pull_request"] }.map do |item|
        issue(item, kind, slugs, saved[item["number"]], &api)
      end
    end
    { "checkedAt"=>time.utc.iso8601, "sites"=>sites, "issues"=>issues.uniq { |item| item["number"] } }
  end
end

if __FILE__ == $PROGRAM_NAME
  path = ARGV.fetch(0)
  previous = File.exist?(path) ? JSON.parse(File.read(path)) : {}
  summary = JSON.parse(File.read("history/summary.json"))
  data = Snapshot.generate(ENV.fetch("CHECKED_AT"), summary, previous, &Snapshot.method(:github))
  File.write(path, JSON.generate(data) + "\n")
  puts "Snapshot #{data['checkedAt']} (#{data['sites'].size} sites, #{data['issues'].size} records)"
end

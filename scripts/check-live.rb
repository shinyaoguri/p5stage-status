# 監視の設定 (.upptimerc.yml) を今の本番に当てる。設定を変える PR で回し、本番に無い目印への変更を止める。
# 判定は Upptime の障害 (down) と同じ。外部サービスの低下 (degraded) は設定の誤りではないので見ない。
require "yaml"
require "open3"

def fetch(url)
  body, status = Open3.capture2(
    "curl", "--disable", "--silent", "--proto", "=https", "--max-time", "10",
    "--user-agent", "p5stage-status/1.0 (+https://status.p5stage.org/)",
    "--write-out", "\n%{response_code}", "--url", url
  )
  return [nil, 0] unless status.success?
  body, _, code = body.b.rpartition("\n")
  [body, code.to_i]
end

def problem(site, body, code)
  codes = site.fetch("expectedStatusCodes", (200..399).to_a)
  return "HTTP #{code}" unless codes.include?(code)
  marker = site["__dangerous__body_down_if_text_missing"]
  "本文に #{marker} が無い" if marker && !body.include?(marker.b)
end

if $PROGRAM_NAME == __FILE__
  failed = YAML.safe_load(File.read(".upptimerc.yml")).fetch("sites").reject do |site|
    result = nil
    2.times do
      result = problem(site, *fetch(site.fetch("url")))
      break unless result
    end
    puts "#{site.fetch("name")}: #{result || "OK"}"
    result.nil?
  end
  unless failed.empty?
    puts "::error::今の本番では障害と判定される設定です。README の「監視の設定を変える」の順に直してください"
    exit 1
  end
end

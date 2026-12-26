require "yaml"
require "minitest/autorun"
require "digest"
require "base64"

class EndpointsTest < Minitest::Test
  def setup
    @sites = YAML.safe_load(File.read(".upptimerc.yml")).fetch("sites")
    @by_slug = @sites.to_h { |site| [site.fetch("slug"), site] }
  end

  def test_distinct_history
    assert_equal @sites.size, @by_slug.size
    %w[p5stage p5stage-health preview github].each { |slug| assert @by_slug.key?(slug) }
  end

  def test_home_requires_the_real_page
    home = @by_slug.fetch("p5stage")
    assert_equal [200], home["expectedStatusCodes"]
    assert_equal %Q(rel="canonical" href="#{home.fetch("url")}"), home["__dangerous__body_down_if_text_missing"]
  end

  def test_runner_must_match_its_parent
    { "preview" => "p5stage.org", "sketch-runner" => "p5stage.org",
      "cast-runner" => "cast.p5stage.org" }.each do |slug, parent|
      site = @by_slug.fetch(slug)
      assert site.fetch("url").end_with?("/runner/")
      assert_equal [200], site.fetch("expectedStatusCodes")
      assert_includes site.fetch("__dangerous__body_down_if_text_missing"), %Q(content="https://#{parent}")
    end
  end

  def test_asset_matches_the_published_fixture
    data = Base64.strict_decode64(File.read("scripts/probe.png.base64").strip)
    assert_equal "https://assets.p5stage.org/a/#{Digest::SHA256.hexdigest(data)}/probe.png",
                 @by_slug.fetch("assets").fetch("url")
  end

  def test_external_script_and_service_worker
    assert_match %r{\Ahttps://cdn\.jsdelivr\.net/npm/p5@\d+\.\d+\.\d+/lib/p5\.min\.js\z},
                 @by_slug.fetch("p5js").fetch("url")
    assert_equal "https://preview.p5stage.org/runner/sw.js", @by_slug.fetch("runner-sw").fetch("url")
  end
end

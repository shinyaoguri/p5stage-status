require "minitest/autorun"
require_relative "../scripts/check-live"

class CheckLiveTest < Minitest::Test
  SITE = { "expectedStatusCodes" => [200], "__dangerous__body_down_if_text_missing" => "目印" }.freeze

  def test_matches_the_monitor
    assert_nil problem(SITE, "<p>目印</p>".b, 200)
    assert_equal "HTTP 503", problem(SITE, "目印".b, 503)
    assert_equal "本文に 目印 が無い", problem(SITE, "<p></p>".b, 200)
    assert_equal "HTTP 0", problem(SITE, nil, 0)
  end

  def test_optional_fields
    assert_nil problem({}, "".b, 200)
    assert_equal "HTTP 404", problem({}, "".b, 404)
  end
end

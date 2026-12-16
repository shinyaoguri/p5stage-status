// 本体の ADR 0070 と同じ選択肢。保存先は status のオリジンに閉じる。
(() => {
  const key = "p5stage:color-scheme";
  const root = document.documentElement;
  const icon = document.querySelector('link[rel="icon"]');
  const prefersLight = matchMedia("(prefers-color-scheme: light)");

  // タブの SVG にはページで選んだ明暗が届かないので、ページ側で画像を選ぶ。
  function updateFavicon() {
    const scheme = root.dataset.scheme ?? (prefersLight.matches ? "light" : "dark");
    const href = scheme === "light" ? "/favicon-light.svg" : "/favicon.svg";
    if (icon.getAttribute("href") !== href) icon.setAttribute("href", href);
  }

  // 初回描画より先に復元する。端末に従う場合は CSS のメディアクエリに任せる。
  try {
    const stored = localStorage.getItem(key);
    if (stored === "light" || stored === "dark") root.dataset.scheme = stored;
  } catch {
    // 保存領域を読めない場合も端末に従う。
  }
  updateFavicon();
  prefersLight.addEventListener("change", updateFavicon);

  document.addEventListener("DOMContentLoaded", () => {
    const group = document.querySelector(".scheme");
    for (const radio of group.querySelectorAll("input")) {
      radio.checked = radio.value === (root.dataset.scheme ?? "system");
      radio.addEventListener("change", () => {
        if (radio.value === "system") delete root.dataset.scheme;
        else root.dataset.scheme = radio.value;
        updateFavicon();
        try {
          localStorage.setItem(key, radio.value);
        } catch {
          // 保存できなくても、このページでは選んだ明暗を保つ。
        }
      });
    }
    group.hidden = false;
  });
})();

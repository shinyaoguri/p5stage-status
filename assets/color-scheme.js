// 本体の ADR 0070 と同じ選択肢。保存先は status のオリジンに閉じる。
(() => {
  const key = "p5stage:color-scheme";
  const root = document.documentElement;

  // 初回描画より先に復元する。端末に従う場合は CSS のメディアクエリに任せる。
  try {
    const stored = localStorage.getItem(key);
    if (stored === "light" || stored === "dark") root.dataset.scheme = stored;
  } catch {
    // 保存領域を読めない場合も端末に従う。
  }

  document.addEventListener("DOMContentLoaded", () => {
    const group = document.querySelector(".scheme");
    for (const radio of group.querySelectorAll("input")) {
      radio.checked = radio.value === (root.dataset.scheme ?? "system");
      radio.addEventListener("change", () => {
        if (radio.value === "system") delete root.dataset.scheme;
        else root.dataset.scheme = radio.value;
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

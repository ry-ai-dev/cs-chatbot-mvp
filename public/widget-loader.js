/*
 * cs-chatbot ウィジェット埋め込みスクリプト。
 * ホストページに以下の1行だけ貼ればiframeとトグルボタンが注入される:
 *
 *   <script src="https://<widget-host>/widget-loader.js" data-widget-url="https://<widget-host>"></script>
 *
 * data-widget-url省略時はこのスクリプト自身のoriginを使う。
 */
(function () {
  "use strict";

  var currentScript = document.currentScript;
  if (!currentScript) return;

  var widgetUrl = currentScript.getAttribute("data-widget-url");
  if (!widgetUrl) {
    var src = currentScript.getAttribute("src") || "";
    try {
      widgetUrl = new URL(src, window.location.href).origin;
    } catch (e) {
      return;
    }
  }
  var widgetOrigin;
  try {
    widgetOrigin = new URL(widgetUrl).origin;
  } catch (e) {
    return;
  }

  var buttonColor = currentScript.getAttribute("data-button-color") || "#4b6b4f";
  var zIndex = 2147483000;

  var style = document.createElement("style");
  style.textContent =
    "#cs-widget-toggle{position:fixed;right:20px;bottom:20px;width:56px;height:56px;border-radius:50%;" +
    "background:" + buttonColor + ";color:#fff;border:none;box-shadow:0 4px 14px rgba(0,0,0,0.2);" +
    "cursor:pointer;z-index:" + zIndex + ";font-size:26px;line-height:56px;text-align:center;padding:0;}" +
    "#cs-widget-frame{position:fixed;right:20px;bottom:88px;width:360px;height:520px;max-width:92vw;" +
    "max-height:75vh;border:none;border-radius:16px;box-shadow:0 10px 32px rgba(0,0,0,0.22);" +
    "z-index:" + zIndex + ";display:none;background:#fff;}" +
    "@media (max-width:480px){#cs-widget-frame{right:4vw;left:4vw;width:92vw;bottom:84px;}}";
  document.head.appendChild(style);

  var iframe = document.createElement("iframe");
  iframe.id = "cs-widget-frame";
  iframe.src = widgetUrl.replace(/\/$/, "") + "/widget";
  iframe.setAttribute("title", "お問い合わせチャット");
  iframe.setAttribute("aria-hidden", "true");

  var toggle = document.createElement("button");
  toggle.id = "cs-widget-toggle";
  toggle.type = "button";
  toggle.setAttribute("aria-label", "お問い合わせチャットを開く");
  toggle.textContent = "💬";

  var isOpen = false;

  function setOpen(next) {
    isOpen = next;
    iframe.style.display = isOpen ? "block" : "none";
    iframe.setAttribute("aria-hidden", isOpen ? "false" : "true");
    toggle.textContent = isOpen ? "✕" : "💬";
    toggle.setAttribute("aria-label", isOpen ? "お問い合わせチャットを閉じる" : "お問い合わせチャットを開く");
    if (isOpen && iframe.contentWindow) {
      iframe.contentWindow.postMessage({ source: "cs-widget-host", type: "open" }, widgetOrigin);
    }
  }

  toggle.addEventListener("click", function () {
    setOpen(!isOpen);
  });

  window.addEventListener("message", function (event) {
    if (event.origin !== widgetOrigin) return;
    var data = event.data;
    if (!data || data.source !== "cs-widget") return;
    if (data.type === "resize" && typeof data.height === "number") {
      var height = Math.max(320, Math.min(data.height, window.innerHeight * 0.75));
      iframe.style.height = height + "px";
    } else if (data.type === "close") {
      setOpen(false);
    }
  });

  document.addEventListener("DOMContentLoaded", mount);
  if (document.readyState === "complete" || document.readyState === "interactive") {
    mount();
  }

  function mount() {
    if (document.getElementById("cs-widget-frame")) return;
    document.body.appendChild(iframe);
    document.body.appendChild(toggle);
  }
})();

// Runs before the bundle: applies the stored colour mode and language so the
// first paint matches the app. A file of its own because of script-src 'self'.
(function () {
  var root = document.documentElement;
  var mode = null;
  try {
    mode = localStorage.getItem("colorMode");
    if (mode !== "light" && mode !== "dark") {
      var legacy = localStorage.getItem("darkMode");
      mode = legacy === "true" ? "dark" : legacy === "false" ? "light" : null;
    }
    var lang = localStorage.getItem("lang");
    if (lang) root.lang = lang;
  } catch (e) {
    // Storage may be disabled
  }
  if (!mode) return;
  root.setAttribute("data-color-mode", mode);
  root.style.colorScheme = mode;
  var metas = document.querySelectorAll('meta[name="theme-color"]');
  for (var i = 0; i < metas.length; i++) {
    metas[i].setAttribute("content", mode === "dark" ? "#1b1e22" : "#ffffff");
  }
})();

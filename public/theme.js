// PodAI theme toggle — dark is the default; a chosen theme persists in localStorage.
// The early inline snippet in each page's <head> sets data-theme before the CSS
// loads, so there is no flash of the wrong theme; this file only wires the button.
(function () {
  var KEY = "podai-theme";
  var root = document.documentElement;

  function current() {
    return root.dataset.theme === "light" ? "light" : "dark";
  }

  // the button always shows the mode you would switch TO
  function paint() {
    var btn = document.getElementById("theme-toggle");
    if (!btn) return;
    var next = current() === "light" ? "dark" : "light";
    btn.textContent = next === "light" ? "☀️" : "🌙";
    btn.setAttribute("aria-label", "Switch to " + next + " mode");
    btn.title = "Switch to " + next + " mode";
  }

  paint();

  var btn = document.getElementById("theme-toggle");
  if (btn) {
    btn.addEventListener("click", function () {
      var next = current() === "light" ? "dark" : "light";
      root.dataset.theme = next;
      try { localStorage.setItem(KEY, next); } catch (e) { /* private mode */ }
      paint();
    });
  }
})();

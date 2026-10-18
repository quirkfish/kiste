// Setzt das Farbschema vor dem ersten Rendern, damit nichts aufblitzt.
// Externe Datei statt Inline-Skript, damit eine strikte CSP möglich bleibt.
try {
  const theme = localStorage.getItem("theme");
  const dark = theme ? theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.classList.toggle("dark", dark);
} catch {}

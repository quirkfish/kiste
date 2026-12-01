// Sets the colour scheme before the first render so nothing flashes.
// An external file instead of an inline script so a strict CSP stays possible.
try {
  const theme = localStorage.getItem("theme");
  const dark = theme ? theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.classList.toggle("dark", dark);
} catch {}

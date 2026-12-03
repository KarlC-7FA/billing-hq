"use client";
import { useEffect, useState } from "react";

// Same Dark / Light switch as 7FA HQ. Remembered per browser; dark by default.
export default function ThemeToggle() {
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  useEffect(() => {
    setTheme(document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark");
  }, []);
  function flip() {
    const next = theme === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try { localStorage.setItem("bhq-theme", next); } catch {}
    setTheme(next);
  }
  return (
    <button className="toggle" onClick={flip} aria-label="Switch theme">
      {theme === "dark" ? "☾ Dark" : "☀ Light"}
    </button>
  );
}

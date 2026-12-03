import "./globals.css";
import type { ReactNode } from "react";
import ThemeToggle from "./theme-toggle";

export const metadata = {
  title: "Billing HQ · 7FA",
  description: "Every 7FA member's billing history in one place",
  icons: { icon: "https://dashboard.sevenfigureagency.com/logo.png" },
};

const themeScript = `try{var t=localStorage.getItem('bhq-theme');document.documentElement.setAttribute('data-theme',t==='light'?'light':'dark')}catch(e){document.documentElement.setAttribute('data-theme','dark')}`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link href="https://fonts.googleapis.com/css2?family=Barlow:wght@800;900&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet" />
      </head>
      <body>
        <div className="shell">
          <aside className="rail">
            <a href="/" className="brand">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="https://dashboard.sevenfigureagency.com/logo.png" alt="Seven Figure Agency" />
              <span><b>Billing HQ</b><small>Seven Figure Agency</small></span>
            </a>
            <div className="label">Billing</div>
            <a className="nav on" href="/">Members</a>
            <div className="label">7FA</div>
            <a className="nav" href="https://dashboard.sevenfigureagency.com/hq#home" target="_blank" rel="noreferrer">7FA HQ ↗</a>
            <div className="foot">Read-only · sources are never changed</div>
          </aside>
          <div>
            <div className="topbar">
              <span className="crumb">Billing HQ</span>
              <ThemeToggle />
            </div>
            <main>{children}</main>
          </div>
        </div>
      </body>
    </html>
  );
}

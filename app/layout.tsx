import "./globals.css";
import type { ReactNode } from "react";

export const metadata = { title: "Billing HQ", description: "7FA member billing history in one place" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="top">
          <a href="/" className="brand">Billing HQ</a>
          <span className="sub">Every member&apos;s billing history in one place · read-only</span>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}

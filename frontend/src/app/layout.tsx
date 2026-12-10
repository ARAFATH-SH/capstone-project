import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { connection } from "next/server";

import { DevApiStatus } from "@/features/health/dev-api-status";
import { publicBaseUrl, siteMetadata, siteViewport } from "@/lib/site-metadata";

import "./globals.css";

// Source Sans 3, the design's font (design/screens/), self-hosted in src/fonts (latin and
// latin-ext, SIL OFL; see src/fonts/README.md) so that no build or page reaches Google Fonts.
// It sets --font-source-sans for the rs-font-sans token, which the body uses (globals.css).
const sourceSans = localFont({
  src: [
    { path: "../fonts/SourceSans3-Regular.woff2", weight: "400", style: "normal" },
    { path: "../fonts/SourceSans3-Medium.woff2", weight: "500", style: "normal" },
    { path: "../fonts/SourceSans3-Bold.woff2", weight: "700", style: "normal" },
  ],
  variable: "--font-source-sans",
  display: "swap",
});

// The metadata is made per request, so the preview image's absolute address follows
// APP_BASE_URL as the server has it (src/lib/site-metadata.ts).
export function generateMetadata(): Metadata {
  return siteMetadata(publicBaseUrl(process.env.APP_BASE_URL));
}

export const viewport: Viewport = siteViewport;

// The root layout holds only the document. The (public) and (app) route groups add the
// signed-out top bar or the signed-in shell (docs/ui-guidelines.md). The page is white, as
// in design/screens; cards stand out by their border and shadow-card.
//
// Every page renders per request: the Content-Security-Policy's nonce (src/proxy.ts) is new
// each time, and Next.js can put it on its scripts only while rendering (slice 29.3).
export default async function RootLayout({ children }: LayoutProps<"/">) {
  await connection();
  return (
    <html lang="en" className={`${sourceSans.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col bg-rs-surface text-rs-text">
        {children}
        <DevApiStatus />
      </body>
    </html>
  );
}

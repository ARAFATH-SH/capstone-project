import type { Metadata, Viewport } from "next";

// The brand kit's teal (design/brand/scholartie/USAGE.md): the browser's toolbar colour and
// the installed app's.
export const brandTeal = "#0E5E63";

export const siteName = "ScholarTie";
export const siteDescription = "Find collaborators, write papers together and choose where to publish.";

// The icons come from the brand kit's "2 Web icons" folder, copied unchanged into public/
// (app-icon-192.png is made from the 512px one by scripts/make-icon-192.mjs).
export const icons = {
  ico: "/favicon.ico",
  svg: "/favicon.svg",
  apple: "/apple-touch-icon-180.png",
  app192: "/app-icon-192.png",
  app512: "/app-icon-512.png",
  appRounded512: "/app-icon-rounded-512.png",
  ogImage: "/og-image.png",
} as const;

// baseUrl is the public address of the web client (APP_BASE_URL). Links shared elsewhere need
// an absolute address for the preview image, so the page's metadata resolves against it.
export function publicBaseUrl(value: string | undefined): URL {
  try {
    return new URL(value || "http://localhost:3000");
  } catch {
    return new URL("http://localhost:3000");
  }
}

// siteMetadata is the root layout's metadata: title, icons, the iPhone home screen and the
// preview image other sites show for a shared link.
export function siteMetadata(baseUrl: URL): Metadata {
  const ogImage = { url: new URL(icons.ogImage, baseUrl).toString(), width: 1200, height: 630, alt: siteName };
  return {
    metadataBase: baseUrl,
    title: siteName,
    description: siteDescription,
    applicationName: siteName,
    icons: {
      icon: [
        { url: icons.ico, sizes: "48x48" },
        { url: icons.svg, type: "image/svg+xml" },
      ],
      apple: [{ url: icons.apple, sizes: "180x180", type: "image/png" }],
    },
    appleWebApp: { capable: true, title: siteName, statusBarStyle: "default" },
    openGraph: {
      type: "website",
      siteName,
      title: siteName,
      description: siteDescription,
      url: baseUrl.toString(),
      images: [ogImage],
    },
    twitter: { card: "summary_large_image", title: siteName, description: siteDescription, images: [ogImage] },
  };
}

export const siteViewport: Viewport = { themeColor: brandTeal };

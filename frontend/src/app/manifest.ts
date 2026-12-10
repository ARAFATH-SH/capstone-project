import type { MetadataRoute } from "next";

import { brandTeal, icons, siteDescription, siteName } from "@/lib/site-metadata";

// The web app manifest (/manifest.webmanifest): the name and icons a browser uses when the
// site is installed. The icons are the brand kit's app icons (design/brand/scholartie).
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: siteName,
    short_name: siteName,
    description: siteDescription,
    start_url: "/home",
    display: "standalone",
    background_color: "#FFFFFF",
    theme_color: brandTeal,
    icons: [
      { src: icons.app192, sizes: "192x192", type: "image/png", purpose: "any" },
      { src: icons.appRounded512, sizes: "512x512", type: "image/png", purpose: "any" },
      // The square tile fills the whole icon and keeps the mark inside the middle 80%, so a
      // system may crop it to its own shape.
      { src: icons.app512, sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}

/** @jest-environment node */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import manifest from "@/app/manifest";

import { brandTeal, icons, publicBaseUrl, siteMetadata, siteViewport } from "./site-metadata";

const publicDir = join(__dirname, "..", "..", "public");

// pngSize reads a PNG's width and height from its IHDR chunk.
function pngSize(file: string) {
  const data = readFileSync(join(publicDir, file));
  expect(data.subarray(1, 4).toString("ascii")).toBe("PNG");
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

describe("siteMetadata", () => {
  const base = new URL("https://scholartie.example");
  const m = siteMetadata(base);

  it("names the site ScholarTie", () => {
    expect(m.title).toBe("ScholarTie");
    expect(m.applicationName).toBe("ScholarTie");
    expect(m.appleWebApp).toMatchObject({ capable: true, title: "ScholarTie" });
  });

  it("lists the kit's favicons and the iPhone icon", () => {
    expect(m.icons).toEqual({
      icon: [
        { url: "/favicon.ico", sizes: "48x48" },
        { url: "/favicon.svg", type: "image/svg+xml" },
      ],
      apple: [{ url: "/apple-touch-icon-180.png", sizes: "180x180", type: "image/png" }],
    });
  });

  it("gives shared links the preview image at an absolute address on the public base URL", () => {
    const image = { url: "https://scholartie.example/og-image.png", width: 1200, height: 630, alt: "ScholarTie" };
    expect(m.metadataBase?.toString()).toBe("https://scholartie.example/");
    expect(m.openGraph).toMatchObject({ siteName: "ScholarTie", url: "https://scholartie.example/", images: [image] });
    expect(m.twitter).toMatchObject({ card: "summary_large_image", images: [image] });
  });

  it("follows the deployment's address", () => {
    const azure = siteMetadata(publicBaseUrl("https://scholartie.southeastasia.cloudapp.azure.com"));
    expect(azure.openGraph?.images).toEqual([expect.objectContaining({ url: "https://scholartie.southeastasia.cloudapp.azure.com/og-image.png" })]);
  });

  it("falls back to the local address when APP_BASE_URL is unset or not a URL", () => {
    expect(publicBaseUrl(undefined).toString()).toBe("http://localhost:3000/");
    expect(publicBaseUrl("not a url").toString()).toBe("http://localhost:3000/");
  });

  it("colours the browser bar with the kit's teal", () => {
    expect(siteViewport.themeColor).toBe("#0E5E63");
  });
});

describe("manifest", () => {
  const m = manifest();

  it("names the app and uses the kit's teal", () => {
    expect(m).toMatchObject({ name: "ScholarTie", short_name: "ScholarTie", theme_color: brandTeal });
  });

  it("has the 192 and 512 pixel icons, each the size it says", () => {
    const sizes = (m.icons ?? []).map((i) => i.sizes);
    expect(sizes).toContain("192x192");
    expect(sizes).toContain("512x512");
    for (const icon of m.icons ?? []) {
      const { width, height } = pngSize(icon.src.slice(1));
      expect(`${width}x${height}`).toBe(icon.sizes);
    }
  });
});

describe("icon files", () => {
  it("are all in public/, at the sizes the metadata says", () => {
    for (const path of Object.values(icons)) expect(existsSync(join(publicDir, path.slice(1)))).toBe(true);
    expect(pngSize("apple-touch-icon-180.png")).toEqual({ width: 180, height: 180 });
    expect(pngSize("og-image.png")).toEqual({ width: 1200, height: 630 });
    expect(pngSize("brand/scholartie-horizontal-colour-on-white@2x.png")).toEqual({ width: 925, height: 256 });
  });

  it("include a favicon.ico with a 48 pixel image and the SVG favicon", () => {
    const ico = readFileSync(join(publicDir, "favicon.ico"));
    expect(ico.readUInt16LE(2)).toBe(1); // an icon resource
    const count = ico.readUInt16LE(4);
    const widths = Array.from({ length: count }, (_, i) => ico[6 + i * 16] || 256);
    expect(widths).toContain(48);
    expect(readFileSync(join(publicDir, "favicon.svg"), "utf8")).toContain("<svg");
  });

  it("replace Next's default favicon, which src/app would add on its own", () => {
    expect(existsSync(join(__dirname, "..", "app", "favicon.ico"))).toBe(false);
    expect(existsSync(join(__dirname, "..", "app", "icon.svg"))).toBe(false);
  });

  it("are the brand kit's files, unchanged", () => {
    const kit = join(__dirname, "..", "..", "..", "design", "brand", "scholartie", "2 Web icons");
    for (const file of ["favicon.ico", "favicon.svg", "apple-touch-icon-180.png", "app-icon-512.png", "app-icon-rounded-512.png", "og-image.png"]) {
      expect(readFileSync(join(publicDir, file)).equals(readFileSync(join(kit, file)))).toBe(true);
    }
  });
});

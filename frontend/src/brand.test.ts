/** @jest-environment node */
import { readdirSync, readFileSync } from "node:fs";
import { extname, join, relative } from "node:path";

// The product is ScholarTie (docs/decisions.md, 2026-12-07). No text in the web client may
// say ResearchSphere again. The old name survives only in the internal identifiers below,
// which no user reads and which would lose data or duplicate calendar events if renamed.
const internalNames = [
  /researchsphere\.accountDeleted/g, // sessionStorage key
  /researchsphere\.pendingVerificationEmail/g, // sessionStorage key
  /researchsphere-session-refresh/g, // Web Locks name shared by the tabs
  /@researchsphere(?![\w.])/g, // calendar event UIDs: a new UID would duplicate imported deadlines
  /localhost:9000\/researchsphere/g, // the local bucket, in tests
];

const root = join(__dirname, "..");
const scanned = new Set([".ts", ".tsx", ".js", ".mjs", ".json", ".css", ".html", ".md", ".svg", ".txt", ".webmanifest"]);
const self = join(__dirname, "brand.test.ts");

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return files(path);
    return scanned.has(extname(e.name)) && path !== self ? [path] : [];
  });
}

describe("product name", () => {
  const all = [...files(join(root, "src")), ...files(join(root, "public"))];

  it("scans the client's source", () => {
    expect(all.length).toBeGreaterThan(100);
  });

  it("never says ResearchSphere outside the internal identifiers", () => {
    const found: string[] = [];
    for (const path of all) {
      let text = readFileSync(path, "utf8");
      for (const allowed of internalNames) text = text.replace(allowed, "");
      text.split("\n").forEach((line, i) => {
        if (/research[\s_-]?sphere/i.test(line)) found.push(`${relative(root, path)}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(found).toEqual([]);
  });

  // The logo comes from the brand kit (components/logo.tsx). The lettered squares that stood
  // in for it, "RS" and the planned "ST", must not come back.
  it("has no lettered stand-in for the logo", () => {
    const found: string[] = [];
    for (const path of all) {
      readFileSync(path, "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (/^\s*(RS|ST)\s*$|>\s*(RS|ST)\s*<|["'`](RS|ST)["'`]|LogoSquare/.test(line)) {
            found.push(`${relative(root, path)}:${i + 1}: ${line.trim()}`);
          }
        });
    }
    expect(found).toEqual([]);
  });
});

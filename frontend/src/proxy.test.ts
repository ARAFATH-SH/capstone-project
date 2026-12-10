/**
 * @jest-environment node
 */
import { NextRequest } from "next/server";

import { config, proxy } from "./proxy";

describe("proxy", () => {
  it("sets a fresh policy with a nonce on the page and on the request Next.js renders", () => {
    const first = proxy(new NextRequest("http://localhost:3000/home"));
    const second = proxy(new NextRequest("http://localhost:3000/home"));
    const policy = first.headers.get("Content-Security-Policy") ?? "";
    expect(policy).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]{24}' 'strict-dynamic'/);
    expect(policy).toContain("frame-ancestors 'none'");
    expect(second.headers.get("Content-Security-Policy")).not.toBe(policy);
    // NextResponse.next passes changed request headers on as x-middleware-request-*.
    expect(first.headers.get("x-middleware-request-content-security-policy")).toBe(policy);
    expect(first.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(first.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(first.headers.get("Permissions-Policy")).toBe("camera=(), microphone=(), geolocation=()");
    expect(first.headers.get("Strict-Transport-Security")).toBeNull();
  });

  it("adds HSTS when the site is served over https", () => {
    const before = process.env.APP_BASE_URL;
    process.env.APP_BASE_URL = "https://scholartie.example";
    try {
      expect(proxy(new NextRequest("https://scholartie.example/")).headers.get("Strict-Transport-Security")).toMatch(/^max-age=/);
    } finally {
      if (before === undefined) delete process.env.APP_BASE_URL;
      else process.env.APP_BASE_URL = before;
    }
  });

  it("leaves out the API and static files", () => {
    const re = new RegExp(`^${config.matcher[0].source}$`);
    expect(re.test("/home")).toBe(true);
    expect(re.test("/projects/1/workspace")).toBe(true);
    expect(re.test("/api/v1/auth/me")).toBe(false);
    expect(re.test("/_next/static/chunks/a.js")).toBe(false);
  });
});

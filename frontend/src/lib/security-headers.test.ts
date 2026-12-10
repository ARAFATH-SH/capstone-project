import { contentSecurityPolicy, HSTS, newNonce, origin, pageHeaders } from "./security-headers";

const base = {
  nonce: "abc123==",
  dev: false,
  https: false,
  connect: ["ws://localhost:8080/api/v1/ws", "ws://localhost:8091"],
  storage: "http://127.0.0.1:9000",
};

function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy.split("; ").map((d) => {
      const [name, ...values] = d.split(" ");
      return [name, values];
    }),
  );
}

describe("contentSecurityPolicy", () => {
  it("allows scripts only with the nonce, and no inline or eval scripts in production", () => {
    const d = directives(contentSecurityPolicy(base));
    expect(d.get("script-src")).toEqual(["'self'", "'nonce-abc123=='", "'strict-dynamic'"]);
    expect(d.get("script-src")).not.toContain("'unsafe-inline'");
  });

  it("adds unsafe-eval only in development", () => {
    expect(directives(contentSecurityPolicy({ ...base, dev: true })).get("script-src")).toContain("'unsafe-eval'");
  });

  it("allows only this origin, the API socket, the sync server and storage to connect", () => {
    const d = directives(contentSecurityPolicy(base));
    expect(d.get("connect-src")).toEqual(["'self'", "ws://localhost:8080", "ws://localhost:8091", "http://127.0.0.1:9000"]);
    expect(d.get("img-src")).toEqual(["'self'", "blob:", "data:", "http://127.0.0.1:9000"]);
    expect(d.get("worker-src")).toEqual(["'self'", "blob:"]);
  });

  it("refuses framing, plugins and foreign forms and bases", () => {
    const d = directives(contentSecurityPolicy(base));
    expect(d.get("frame-ancestors")).toEqual(["'none'"]);
    expect(d.get("frame-src")).toEqual(["'none'"]);
    expect(d.get("object-src")).toEqual(["'none'"]);
    expect(d.get("base-uri")).toEqual(["'self'"]);
    expect(d.get("form-action")).toEqual(["'self'"]);
  });

  it("upgrades insecure requests only under https", () => {
    expect(contentSecurityPolicy(base)).not.toContain("upgrade-insecure-requests");
    expect(contentSecurityPolicy({ ...base, https: true })).toContain("upgrade-insecure-requests");
  });

  it("drops what is not a URL and repeats nothing", () => {
    const d = directives(contentSecurityPolicy({ ...base, connect: ["not a url", "http://127.0.0.1:9000/x"] }));
    expect(d.get("connect-src")).toEqual(["'self'", "http://127.0.0.1:9000"]);
  });
});

describe("origin", () => {
  it("keeps the scheme, host and port", () => {
    expect(origin("wss://sync.example.org:8443/path?q=1")).toBe("wss://sync.example.org:8443");
    expect(origin("nope")).toBe("");
  });
});

describe("pageHeaders", () => {
  it("sets nosniff, the referrer and permissions policies, and HSTS only under https", () => {
    expect(pageHeaders(false)).toEqual({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    });
    expect(pageHeaders(true)["Strict-Transport-Security"]).toBe(HSTS);
  });
});

describe("newNonce", () => {
  it("is 16 random bytes in base64, new each time", () => {
    const a = newNonce();
    expect(atob(a)).toHaveLength(16);
    expect(newNonce()).not.toBe(a);
  });
});

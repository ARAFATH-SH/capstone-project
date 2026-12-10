// HTTP load test of the real API (slice 29, chunk 29.4; docs/performance.md).
//
// Run it through `make loadtest`, which starts k6 in Docker (image pinned in the Makefile) with
// this folder at /loadtest and the sample content at /content. Each virtual user (VU) is one
// sample account (sample-NNNNN@sample.researchsphere.local, SAMPLE_PASSWORD): it signs in once,
// then repeats a mix of what a signed-in researcher does, with a pause between actions.
//
// Sign-in is limited to 10 a minute per client address (NFR-8.3). The API must be started with
// TRUSTED_PROXIES=127.0.0.1/32; each VU then sends its own X-Forwarded-For address, as real
// users behind a reverse proxy would. Nothing in the API is bypassed.
//
// Settings (-e NAME=value; the Makefile passes them):
//   BASE      the origin to load (default http://localhost:8080, the API itself;
//             http://localhost:3000 goes through the Next.js rewrite)
//   PROFILE   target (default) or stress
//   USERS     the target's number of VUs (default 200)
//   HOLD      the target's steady time (default 5m)
//   FIRST     the first sample account's number (default 0)
//   STEPS     the stress profile's user counts, comma-separated (default 100,200,300,400,600)
//   STEP_RAMP the stress profile's ramp to each step, in seconds (default 30)
//   COLD      the share of searches with a fresh two-word query, which the API's query-vector
//             cache has not seen, so the AI service embeds it (default 0.3; 0 for none)
//   PASSWORD  SAMPLE_PASSWORD (required)
//   OUT       where handleSummary writes its JSON (default /out/summary.json)

import http from "k6/http";
import { check, sleep } from "k6";
import exec from "k6/execution";
import { Counter } from "k6/metrics";

const BASE = (__ENV.BASE || "http://localhost:8080").replace(/\/$/, "");
const API = `${BASE}/api/v1`;
const PROFILE = __ENV.PROFILE || "target";
const USERS = parseInt(__ENV.USERS || "200", 10);
const HOLD = __ENV.HOLD || "5m";
const FIRST = parseInt(__ENV.FIRST || "0", 10);
const PASSWORD = __ENV.PASSWORD || "";
const OUT = __ENV.OUT || "/out/summary.json";

// The stress steps: VUs held for STEP_HOLD each after a STEP_RAMP ramp.
const STEPS = (__ENV.STEPS || "100,200,300,400,600").split(",").map((n) => parseInt(n, 10));
const STEP_RAMP = parseInt(__ENV.STEP_RAMP || "30", 10); // seconds
const COLD = parseFloat(__ENV.COLD || "0.3");
const STEP_HOLD = 120; // seconds

// Query words: the sample clusters' interests (English) and some Bangla ones, as users type them.
const clusters = JSON.parse(open("/content/clusters.json"));
const words = clusters.flatMap((c) => c.interests);
const bnWords = clusters.flatMap((c) => c.bn_interests || []);

// The routes, by the tag each request carries. NFR-1 covers recommendations and search.
const NFR1 = [
  "GET /recommendations/people",
  "GET /recommendations/projects",
  "GET /search/people",
  "GET /search/projects",
  "GET /search/posts",
];
const OTHER = [
  "POST /auth/login",
  "POST /auth/refresh",
  "GET /feed",
  "GET /notifications",
  "GET /notifications/unread-count",
  "GET /messages/unread-count",
  "GET /profiles/{id}",
  "GET /connections",
  "POST /messages/direct",
  "GET /conversations",
];
export const ROUTES = [...NFR1, ...OTHER];

const rateLimited = new Counter("rate_limited");

function scenario() {
  if (PROFILE === "stress") {
    const stages = [];
    for (const n of STEPS) {
      stages.push({ duration: `${STEP_RAMP}s`, target: n }, { duration: `${STEP_HOLD}s`, target: n });
    }
    stages.push({ duration: "30s", target: 0 });
    return { executor: "ramping-vus", startVUs: 0, stages, gracefulRampDown: "30s" };
  }
  return {
    executor: "ramping-vus",
    startVUs: 0,
    stages: [
      { duration: "2m", target: USERS },
      { duration: HOLD, target: USERS },
      { duration: "1m", target: 0 },
    ],
    gracefulRampDown: "30s",
  };
}

// Per-route thresholds make k6 keep per-route numbers. NFR-1 routes fail the run at p95 2 s;
// the others carry a loose bound only so their numbers are reported. In the stress profile the
// run is meant to break, so nothing fails it, and each step gets its own numbers.
function thresholds() {
  const t = {};
  const stress = PROFILE === "stress";
  for (const r of ROUTES) {
    const limit = NFR1.includes(r) && !stress ? 2000 : 60000;
    t[`http_req_duration{name:${r}}`] = [`p(95)<${limit}`];
    t[`http_req_failed{name:${r}}`] = [stress ? "rate<=1" : "rate<0.01"];
    if (stress) {
      for (const n of STEPS) {
        t[`http_req_duration{name:${r},step:${n}}`] = ["p(95)<60000"];
        t[`http_req_failed{name:${r},step:${n}}`] = ["rate<=1"];
      }
    }
  }
  t.http_req_failed = [stress ? "rate<=1" : "rate<0.01"];
  if (stress) {
    for (const n of STEPS) {
      t[`http_req_duration{step:${n}}`] = ["p(95)<60000"];
      t[`http_req_failed{step:${n}}`] = ["rate<=1"];
    }
  }
  return t;
}

export const options = {
  scenarios: { users: scenario() },
  thresholds: thresholds(),
  summaryTrendStats: ["avg", "min", "med", "p(95)", "p(99)", "max", "count"],
  // A VU is one signed-in user: keep its cookies across iterations (k6 empties them by default).
  noCookiesReset: true,
  userAgent: "researchsphere-loadtest",
};

export function setup() {
  if (!PASSWORD) {
    throw new Error("PASSWORD (SAMPLE_PASSWORD) is not set");
  }
  const h = http.get(`${API}/health`, { tags: { name: "setup" } });
  if (h.status !== 200) {
    throw new Error(`the API does not answer at ${API}/health (status ${h.status})`);
  }
  return { started: Date.now() };
}

// stepOf names the stress step running at elapsed ms, for the per-step numbers.
function stepOf(elapsedMs) {
  let t = 0;
  for (const n of STEPS) {
    t += (STEP_RAMP + STEP_HOLD) * 1000;
    if (elapsedMs < t) return String(n);
  }
  return String(STEPS[STEPS.length - 1]);
}

// Each VU keeps its state across iterations (a VU is one user).
const me = { signedIn: false, id: "", peers: [], seen: [], addr: "" };

function addrFor(vu) {
  // 10.x.y.z, distinct per VU, never a trusted proxy.
  const n = vu + 256;
  return `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}`;
}

function params(name, data) {
  const tags = { name };
  if (PROFILE === "stress") tags.step = stepOf(Date.now() - data.started);
  return {
    tags,
    headers: { "Content-Type": "application/json", "X-Forwarded-For": me.addr },
    responseCallback: http.expectedStatuses({ min: 200, max: 299 }),
  };
}

// call sends one request and, on an expired access token, refreshes once and retries.
function call(method, path, body, name, data) {
  const url = `${API}${path}`;
  const send = () => http.request(method, url, body === undefined ? null : JSON.stringify(body), params(name, data));
  let res = send();
  if (res.status === 401) {
    const r = http.post(`${API}/auth/refresh`, null, params("POST /auth/refresh", data));
    if (r.status === 200) {
      res = send();
    } else {
      me.signedIn = false;
    }
  }
  if (res.status === 429) rateLimited.add(1, { name });
  return res;
}

function signIn(data) {
  const vu = exec.vu.idInTest;
  me.addr = addrFor(vu);
  const seq = FIRST + vu - 1;
  const email = `sample-${String(seq).padStart(5, "0")}@sample.researchsphere.local`;
  const res = http.post(`${API}/auth/login`, JSON.stringify({ email, password: PASSWORD }), params("POST /auth/login", data));
  if (!check(res, { "signed in": (r) => r.status === 200 })) {
    return false;
  }
  me.id = res.json("id");
  me.signedIn = true;
  return true;
}

function pickWord() {
  const list = Math.random() < 0.15 && bnWords.length > 0 ? bnWords : words;
  const one = () => list[Math.floor(Math.random() * list.length)];
  // A fresh pair is almost never in the query-vector cache (thousands of pairs per language).
  return Math.random() < COLD ? `${one()} ${one()}` : one();
}

function uuid4() {
  const h = "0123456789abcdef";
  let s = "";
  for (let i = 0; i < 36; i++) {
    if (i === 8 || i === 13 || i === 18 || i === 23) s += "-";
    else if (i === 14) s += "4";
    else if (i === 19) s += h[8 + Math.floor(Math.random() * 4)];
    else s += h[Math.floor(Math.random() * 16)];
  }
  return s;
}

function remember(ids) {
  for (const id of ids) {
    if (id && id !== me.id && !me.seen.includes(id)) me.seen.push(id);
  }
  if (me.seen.length > 50) me.seen = me.seen.slice(-50);
}

// The mix: weights out of 100 for the action taken this iteration. The two unread counts are
// polled every iteration, as an open tab does.
const MIX = [
  [25, "feed"],
  [15, "profile"],
  [10, "recsPeople"],
  [5, "recsProjects"],
  [8, "searchPeople"],
  [4, "searchProjects"],
  [4, "searchPosts"],
  [5, "notifications"],
  [5, "message"],
  [5, "conversations"],
  [14, "connections"],
];

const actions = {
  feed(d) {
    const r = call("GET", "/feed", undefined, "GET /feed", d);
    if (r.status === 200) remember((r.json("items") || []).map((p) => p.author && p.author.userId));
  },
  profile(d) {
    const id = me.seen.length > 0 ? me.seen[Math.floor(Math.random() * me.seen.length)] : me.id;
    call("GET", `/profiles/${id}`, undefined, "GET /profiles/{id}", d);
  },
  recsPeople(d) {
    const r = call("GET", "/recommendations/people", undefined, "GET /recommendations/people", d);
    if (r.status === 200) remember((r.json("items") || []).map((p) => p.userId));
  },
  recsProjects(d) {
    call("GET", "/recommendations/projects", undefined, "GET /recommendations/projects", d);
  },
  searchPeople(d) {
    const r = call("GET", `/search/people?q=${encodeURIComponent(pickWord())}`, undefined, "GET /search/people", d);
    if (r.status === 200) remember((r.json("items") || []).map((p) => p.userId));
  },
  searchProjects(d) {
    call("GET", `/search/projects?q=${encodeURIComponent(pickWord())}`, undefined, "GET /search/projects", d);
  },
  searchPosts(d) {
    call("GET", `/search/posts?q=${encodeURIComponent(pickWord())}`, undefined, "GET /search/posts", d);
  },
  notifications(d) {
    call("GET", "/notifications", undefined, "GET /notifications", d);
  },
  connections(d) {
    const r = call("GET", "/connections", undefined, "GET /connections", d);
    if (r.status === 200) {
      me.peers = (r.json("items") || []).map((c) => c.userId);
      remember(me.peers);
    }
  },
  message(d) {
    if (me.peers.length === 0) {
      actions.connections(d);
      if (me.peers.length === 0) return;
    }
    const to = me.peers[Math.floor(Math.random() * me.peers.length)];
    call("POST", "/messages/direct", { userId: to, body: `Load test message ${uuid4().slice(0, 8)}`, clientId: uuid4() },
      "POST /messages/direct", d);
  },
  conversations(d) {
    call("GET", "/conversations", undefined, "GET /conversations", d);
  },
};

export default function (data) {
  if (!me.signedIn) {
    if (!signIn(data)) {
      sleep(5);
      return;
    }
    actions.connections(data);
  }
  call("GET", "/notifications/unread-count", undefined, "GET /notifications/unread-count", data);
  call("GET", "/messages/unread-count", undefined, "GET /messages/unread-count", data);
  let x = Math.random() * 100;
  for (const [w, name] of MIX) {
    if (x < w) {
      actions[name](data);
      break;
    }
    x -= w;
  }
  sleep(3 + Math.random() * 5);
}

// handleSummary prints one line per route and writes the full summary as JSON.
export function handleSummary(data) {
  const m = data.metrics;
  const fmt = (v) => (v === undefined ? "-" : v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${v.toFixed(1)} ms`);
  const row = (label, dur, failed) => {
    const v = (dur && dur.values) || {};
    const f = (failed && failed.values) || {};
    return `| ${label} | ${v.count || 0} | ${fmt(v.med)} | ${fmt(v["p(95)"])} | ${fmt(v["p(99)"])} | ${fmt(v.max)} | ${((f.rate || 0) * 100).toFixed(2)}% |`;
  };
  const lines = [
    `Profile ${PROFILE}${PROFILE === "target" ? `, ${USERS} users, hold ${HOLD}` : ""}, base ${BASE}`,
    "",
    "| Route | Requests | p50 | p95 | p99 | max | errors |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const r of ROUTES) {
    lines.push(row(r, m[`http_req_duration{name:${r}}`], m[`http_req_failed{name:${r}}`]));
  }
  lines.push(row("**all**", m.http_req_duration, m.http_req_failed));
  if (PROFILE === "stress") {
    lines.push("", "| Step (users) | Requests | p50 | p95 | p99 | max | errors |", "| --- | ---: | ---: | ---: | ---: | ---: | ---: |");
    for (const n of STEPS) {
      lines.push(row(String(n), m[`http_req_duration{step:${n}}`], m[`http_req_failed{step:${n}}`]));
    }
    for (const n of STEPS) {
      lines.push("", `Step ${n}:`, "", "| Route | Requests | p50 | p95 | p99 | max | errors |", "| --- | ---: | ---: | ---: | ---: | ---: | ---: |");
      for (const r of ROUTES) {
        lines.push(row(r, m[`http_req_duration{name:${r},step:${n}}`], m[`http_req_failed{name:${r},step:${n}}`]));
      }
    }
  }
  const rl = m.rate_limited ? m.rate_limited.values.count : 0;
  lines.push("", `Rate limited (429): ${rl}. Iterations: ${m.iterations ? m.iterations.values.count : 0}. ` +
    `Throughput: ${m.http_reqs ? m.http_reqs.values.rate.toFixed(1) : 0} requests/s.`);
  const text = lines.join("\n") + "\n";
  return { stdout: text, [OUT]: JSON.stringify(data, null, 1), [OUT.replace(/\.json$/, ".md")]: text };
}

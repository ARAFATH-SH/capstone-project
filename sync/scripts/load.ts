import { spawn, type ChildProcess } from "node:child_process";
import { Redis } from "ioredis";
import { FakeApi } from "../test/fake-api.ts";
import { connect, origin, sleep, testRedisUrl, until, type Client } from "../test/helpers.ts";
import { addrFor, RealApi, sampleEmail, type RealFile } from "./real-stack.ts";

// NFR-2 and NFR-12 (docs/evaluation.md, "Real-time editing"; docs/performance.md): 10 files, each
// edited by 4 members at once, typing 5 times a second. Reports the time from one member's edit
// to the other three seeing it (target: p95 under 1 s) and from an edit to its store (target:
// every edit within 5 s, NFR-10.1).
//
// Two targets (LOAD_TARGET):
// - fake (default; make sync-load [seconds=60]): the sync server runs in a process of its own and
//   the API is the in-memory fake with a store time of STORE_MS, so this measures the sync server,
//   not PostgreSQL. Needs Redis (make up); uses TEST_REDIS_URL (DB 15), which it empties.
// - real (make sync-load real=1): the running API (LOAD_API_URL, default
//   http://localhost:8080/api/v1, started with TRUSTED_PROXIES=127.0.0.1/32) and the running sync
//   server (LOAD_SYNC_URL, default ws://127.0.0.1:SYNC_PORT). 40 sample accounts from LOAD_FIRST
//   (default 9000; SAMPLE_PASSWORD) sign in; 10 of them each create a project and invite three
//   editors, who accept; every connection gets a real ticket. A store is seen by polling the
//   file's text through the public API every LOAD_POLL_MS (250), so save delays are measured to
//   within that. The projects are deleted at the end, also after a failure.

const target = process.env.LOAD_TARGET ?? "fake";
const files = Number(process.env.LOAD_FILES ?? 10);
const editorsPerFile = Number(process.env.LOAD_EDITORS ?? 4);
const seconds = Number(process.env.LOAD_SECONDS ?? 60);
const perSecond = Number(process.env.LOAD_RATE ?? 5);
const storeMs = Number(process.env.STORE_MS ?? 20);
const pollMs = Number(process.env.LOAD_POLL_MS ?? 250);
if (target !== "fake" && target !== "real") throw new Error(`LOAD_TARGET must be fake or real, not ${target}`);

const sentAt = new Map<string, number>();
const storedAt = new Map<string, number>();
const latencies: number[] = [];
const tokenPattern = /\[f\d+u\d+n\d+\]/g;
const seeStored = (content: string, at: number) => {
  for (const t of content.match(tokenPattern) ?? []) if (!storedAt.has(t)) storedAt.set(t, at);
};

/** One file to edit: who edits it, each with the token function its provider calls on connect. */
interface Row {
  fileId: string;
  tokens: (() => Promise<string>)[];
}

let syncUrl: string;
const rows: Row[] = [];
let stores: () => number;
let cleanup: () => Promise<void>;
let server: ChildProcess | undefined;
let serverOut = "";

if (target === "fake") {
  const api = new FakeApi();
  await api.start();
  api.storeDelayMs = storeMs;
  const redisUrl = testRedisUrl();
  const redis = new Redis(redisUrl);
  await redis.flushdb();
  redis.disconnect();
  const port = 18900 + Math.floor(Math.random() * 90);
  server = spawn(process.execPath, ["src/main.ts"], {
    env: {
      ...process.env, SYNC_PORT: String(port), SYNC_HOST: "127.0.0.1", API_INTERNAL_URL: api.url,
      SYNC_SERVICE_TOKEN: api.token, REDIS_URL: redisUrl, APP_BASE_URL: origin, LOG_LEVEL: "warn",
      // Every simulated editor may edit; a run with LOAD_EDITORS above 8 is refused at startup.
      SYNC_MAX_EDITORS_PER_FILE: String(editorsPerFile),
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  server.stdout!.on("data", (d: Buffer) => { serverOut += d.toString(); });
  await sleep(1500);
  syncUrl = `ws://127.0.0.1:${port}`;
  api.onStore = (r) => { seeStored(r.content, r.at); };
  for (let f = 0; f < files; f++) {
    const users = Array.from({ length: editorsPerFile }, () => crypto.randomUUID());
    const pid = api.project(Object.fromEntries(users.map((u) => [u, "editor" as const])));
    const fid = api.file(pid, "\\documentclass{article}\n");
    rows.push({ fileId: fid, tokens: users.map((u) => async () => api.ticket(u, fid)) });
  }
  stores = () => api.stores.length;
  cleanup = async () => {
    server!.kill("SIGTERM");
    await new Promise((r) => server!.once("exit", r));
    await api.stop();
  };
} else {
  const password = process.env.SAMPLE_PASSWORD ?? "";
  if (!password) throw new Error("set SAMPLE_PASSWORD (make sample-data uses it)");
  const api = new RealApi(process.env.LOAD_API_URL ?? "http://localhost:8080/api/v1");
  syncUrl = process.env.LOAD_SYNC_URL ?? `ws://127.0.0.1:${process.env.SYNC_PORT ?? 8091}`;
  const first = Number(process.env.LOAD_FIRST ?? 9000);
  const made: RealFile[] = [];
  const run = { polling: true };
  let poller: Promise<void> = Promise.resolve();
  cleanup = async () => {
    run.polling = false;
    await poller;
    for (const f of made) {
      const status = await api.deleteProject(f).catch(() => 0);
      if (status !== 204) console.log(`could not delete project ${f.projectId} (HTTP ${status}); delete it by hand`);
    }
  };
  try {
    const users = [];
    for (let i = 0; i < files * editorsPerFile; i++) {
      users.push(await api.signIn(sampleEmail(first + i), password, addrFor(i)));
    }
    const runId = Date.now().toString(36);
    for (let f = 0; f < files; f++) {
      const group = users.slice(f * editorsPerFile, (f + 1) * editorsPerFile);
      const file = await api.project(group[0]!, group.slice(1), `Sync load ${runId} file ${f}`);
      made.push(file);
      rows.push({ fileId: file.fileId, tokens: file.editors.map((u) => () => api.ticket(u, file)) });
    }
    console.log(`real stack: ${made.length} projects through ${api.base}, sync server ${syncUrl}`);
  } catch (err) {
    await cleanup();
    throw err;
  }
  let reads = 0;
  stores = () => reads;
  poller = (async () => {
    while (run.polling) {
      await Promise.all(made.map(async (f) => {
        const text = await api.stored(f.owner, f).catch(() => null);
        reads++;
        if (text !== null) seeStored(text, Date.now());
      }));
      await sleep(pollMs);
    }
  })();
}

const clients: Client[][] = [];
for (const row of rows) {
  const line: Client[] = [];
  for (const token of row.tokens) {
    const c = connect(syncUrl, row.fileId, { token });
    c.text.observe((ev) => {
      if (ev.transaction.local) return;
      const now = Date.now();
      for (const d of ev.delta) {
        if (typeof d.insert !== "string") continue;
        for (const t of d.insert.match(tokenPattern) ?? []) {
          const at = sentAt.get(t);
          if (at !== undefined) latencies.push(now - at);
        }
      }
    });
    line.push(c);
  }
  clients.push(line);
}

let ok: boolean;
try {
  await until(() => clients.flat().every((c) => c.failed !== undefined || c.session() !== undefined), "every client connected", 30_000)
    .catch(() => undefined);
  await Promise.race([Promise.all(clients.flat().map((c) => c.synced)), sleep(30_000)]);
  const failed = clients.flat().filter((c) => c.failed !== undefined);
  if (failed.length > 0) throw new Error(`${failed.length} clients refused: ${failed[0]!.failed}`);
  console.log(`connected: ${files} files x ${editorsPerFile} editors (${target}); typing ${perSecond}/s each for ${seconds} s`);

  let seq = 0;
  const stopAt = Date.now() + seconds * 1000;
  const typers = clients.flatMap((row, f) => row.map(async (c, u) => {
    await sleep(Math.random() * (1000 / perSecond)); // spread the clients over the interval
    while (Date.now() < stopAt) {
      const t = `[f${f}u${u}n${seq++}]`;
      sentAt.set(t, Date.now());
      c.type(t);
      await sleep(1000 / perSecond);
    }
  }));
  await Promise.all(typers);
  const lastEdit = Date.now();
  await until(() => storedAt.size >= sentAt.size, "every edit stored", 15_000).catch(() => undefined);
  const settled = Date.now();

  const pct = (xs: number[], p: number) => {
    if (xs.length === 0) return NaN;
    const sorted = [...xs].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
  };
  const saveDelays = [...sentAt].filter(([t]) => storedAt.has(t)).map(([t, at]) => storedAt.get(t)! - at);
  const lost = [...sentAt.keys()].filter((t) => !storedAt.has(t));
  const startedAt = Math.min(...sentAt.values());
  const worst = [...sentAt].filter(([t]) => storedAt.has(t)).map(([t, at]) => ({ t, sentS: (at - startedAt) / 1000, delay: storedAt.get(t)! - at }))
    .sort((a, b) => b.delay - a.delay).slice(0, 5);
  const expectedDeliveries = sentAt.size * (editorsPerFile - 1);
  let diverged = 0;
  for (const row of clients) {
    const texts = new Set(row.map((c) => c.text.toJSON()));
    if (texts.size !== 1) diverged++;
  }

  console.log(JSON.stringify({
    target, files, editorsPerFile, seconds, ratePerEditor: perSecond,
    ...(target === "fake" ? { storeMs } : { pollMs }),
    edits: sentAt.size,
    updateLatencyMs: { deliveries: latencies.length, expected: expectedDeliveries, p50: pct(latencies, 50), p95: pct(latencies, 95), p99: pct(latencies, 99), max: Math.max(...latencies) },
    saveDelayMs: { stored: saveDelays.length, p50: pct(saveDelays, 50), p95: pct(saveDelays, 95), max: Math.max(...saveDelays) },
    lastEditToSettledMs: settled - lastEdit,
    [target === "fake" ? "stores" : "fileReads"]: stores(),
    worstSaves: worst,
    lostEdits: lost.length,
    divergedFiles: diverged,
  }, null, 2));

  ok = pct(latencies, 95) < 1000 && Math.max(...saveDelays) < 5000 && lost.length === 0 && diverged === 0 &&
    latencies.length === expectedDeliveries;
} finally {
  for (const c of clients.flat()) c.destroy();
  await cleanup();
}
if (serverOut.includes('"level":"ERROR"')) console.log("server errors:\n" + serverOut);
console.log(ok ? "PASS: NFR-2 p95 < 1 s, NFR-10.1 every edit stored within 5 s, nothing lost" : "FAIL");
process.exit(ok ? 0 : 1);

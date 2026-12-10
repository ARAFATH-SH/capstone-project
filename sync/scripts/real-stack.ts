// The real stack for `make sync-load real=1` (slice 29, chunk 29.4; NFR-2, NFR-10.1, NFR-12):
// sample accounts sign in to the running API, owners create projects through the public API,
// invite editors who accept, and every connection gets its ticket from the real
// POST /collab-ticket, so the ticket, membership and role checks are the product's own. The sync
// server is the running `make sync`, which stores through the API's internal listener into
// PostgreSQL. A store is seen by reading the file through the public API (the text the database
// holds), polled every pollMs.
//
// Sign-in is limited to 10 a minute per client address (NFR-8.3): the API must run with
// TRUSTED_PROXIES=127.0.0.1/32, and each account sends its own X-Forwarded-For.

export interface User {
  email: string;
  id: string;
  addr: string;
  cookies: Map<string, string>;
}

export interface RealFile {
  projectId: string;
  title: string;
  fileId: string;
  owner: User;
  editors: User[]; // the owner first
}

export class RealApi {
  readonly base: string;
  constructor(base: string) {
    this.base = base.replace(/\/$/, "");
  }

  async call(u: User | null, method: string, path: string, body?: unknown, addr?: string): Promise<{ status: number; body: unknown }> {
    const headers: Record<string, string> = { "X-Forwarded-For": u?.addr ?? addr ?? "10.250.0.1" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (u && u.cookies.size > 0) headers.Cookie = [...u.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    const res = await fetch(`${this.base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (u) {
      for (const c of res.headers.getSetCookie()) {
        const [pair] = c.split(";");
        const eq = pair!.indexOf("=");
        u.cookies.set(pair!.slice(0, eq).trim(), pair!.slice(eq + 1).trim());
      }
    }
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // not JSON: keep the text
    }
    return { status: res.status, body: parsed };
  }

  async signIn(email: string, password: string, addr: string): Promise<User> {
    const u: User = { email, id: "", addr, cookies: new Map() };
    const r = await this.call(u, "POST", "/auth/login", { email, password });
    if (r.status !== 200) throw new Error(`sign-in as ${email}: HTTP ${r.status} ${JSON.stringify(r.body)}`);
    u.id = (r.body as { id: string }).id;
    return u;
  }

  /** One project per owner with main.tex, the other users invited as editors and accepted. */
  async project(owner: User, editors: User[], title: string): Promise<RealFile> {
    const created = await this.call(owner, "POST", "/projects", { title, description: "Throwaway project of make sync-load real=1." });
    if (created.status !== 201) throw new Error(`create project: HTTP ${created.status} ${JSON.stringify(created.body)}`);
    const projectId = (created.body as { id: string }).id;
    for (const e of editors) {
      const inv = await this.call(owner, "POST", `/projects/${projectId}/invitations`, { userId: e.id, role: "editor" });
      if (inv.status !== 201) throw new Error(`invite ${e.email}: HTTP ${inv.status} ${JSON.stringify(inv.body)}`);
      const acc = await this.call(e, "POST", `/projects/${projectId}/invitations/${(inv.body as { id: string }).id}/accept`);
      if (acc.status >= 300) throw new Error(`accept as ${e.email}: HTTP ${acc.status} ${JSON.stringify(acc.body)}`);
    }
    const tree = await this.call(owner, "GET", `/projects/${projectId}/files`);
    const t = tree.body as { items: { id: string; path: string }[]; mainFilePath: string };
    const main = t.items.find((f) => f.path === t.mainFilePath);
    if (!main) throw new Error(`project ${projectId} has no main file`);
    return { projectId, title, fileId: main.id, owner, editors: [owner, ...editors] };
  }

  async ticket(u: User, f: RealFile): Promise<string> {
    const r = await this.call(u, "POST", `/projects/${f.projectId}/files/${f.fileId}/collab-ticket`);
    if (r.status !== 200) throw new Error(`collab ticket for ${u.email}: HTTP ${r.status} ${JSON.stringify(r.body)}`);
    return (r.body as { ticket: string }).ticket;
  }

  /** The text the database holds for the file. */
  async stored(u: User, f: RealFile): Promise<string | null> {
    const r = await this.call(u, "GET", `/projects/${f.projectId}/files/${f.fileId}`);
    if (r.status === 401) {
      await this.call(u, "POST", "/auth/refresh");
      return null;
    }
    if (r.status !== 200) return null;
    return (r.body as { content?: string }).content ?? null;
  }

  async deleteProject(f: RealFile): Promise<number> {
    await this.call(f.owner, "POST", "/auth/refresh"); // the run may outlast the access token
    return (await this.call(f.owner, "DELETE", `/projects/${f.projectId}?confirm=${encodeURIComponent(f.title)}`)).status;
  }
}

/** 10.200.x.y, distinct per account and never a trusted proxy. */
export function addrFor(i: number): string {
  return `10.200.${(i >> 8) & 255}.${i & 255}`;
}

export function sampleEmail(seq: number): string {
  return `sample-${String(seq).padStart(5, "0")}@sample.researchsphere.local`;
}

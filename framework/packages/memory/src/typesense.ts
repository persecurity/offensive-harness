import { z } from "zod";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { SearchDocument } from "@hydra/contracts";
import { localEndpoint, type Projection } from "./project.js";

const fields = [
  { name: "category", type: "string", facet: true },
  { name: "fingerprint", type: "string" },
  ...[
    "runId",
    "nodeId",
    "requirement",
    "attemptId",
    "observationId",
    "evidenceId",
    "kind",
    "pointer",
    "traceDigest",
  ].map((name) => ({ name, type: "string", optional: true })),
  { name: "evidenceVersion", type: "int64", optional: true },
  ...["redacted", "current"].map((name) => ({ name, type: "bool", optional: true })),
];

/** Typesense joins the parts of "read/write" into one word without these separators. */
const token_separators = ["-", "/", "_", "."];
/** A younger collection can belong to a rebuild that still runs. */
const ORPHAN_AGE_SECONDS = 3600;

export class TypesenseIndex {
  private base: string;
  constructor(
    url: string,
    private key: string,
    private send: typeof fetch = fetch,
  ) {
    this.base = localEndpoint(url, ["http:", "https:"]);
    if (!key.trim()) throw Error("Missing TYPESENSE_API_KEY");
  }

  private async request(path: string, method = "GET", body?: string, optional = false) {
    const res = await this.send(this.base + path, {
      method,
      body,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: {
        "X-TYPESENSE-API-KEY": this.key,
        "Content-Type": path.includes("/import?") ? "text/plain" : "application/json",
      },
    });
    if (optional && res.status === 404) return null;
    if (!res.ok) throw Error("Typesense request failed with status " + res.status);
    return res;
  }

  private async collection(p: Projection) {
    if (!/^hydra_p5_[a-f0-9]{64}$/.test(p.scope)) throw Error("Invalid index scope");
    const response = await this.request("/aliases/" + p.scope, "GET", undefined, true);
    if (!response) return null;
    const name = z
      .object({ collection_name: z.string() })
      .parse(await response.json()).collection_name;
    if (!new RegExp("^" + p.scope + "_[a-f0-9]{32}$").test(name))
      throw Error("Unexpected Typesense alias target");
    return name;
  }

  private async check(name: string, p: Projection) {
    const base = "/collections/" + name;
    const meta = await this.request(base, "GET", undefined, true);
    if (!meta) return false;
    const info = z.object({ num_documents: z.number() }).parse(await meta.json());
    const manifest = await this.request(base + "/documents/manifest", "GET", undefined, true);
    if (!manifest) return false;
    const marker = z.object({ fingerprint: z.string() }).parse(await manifest.json());
    return marker.fingerprint === p.fingerprint && info.num_documents === p.documents.length + 1;
  }

  async status(p: Projection) {
    const name = await this.collection(p);
    return !name ? "missing" : (await this.check(name, p)) ? "current" : "stale";
  }

  async rebuild(p: Projection) {
    const previous = await this.collection(p);
    const name = p.scope + "_" + randomUUID().replaceAll("-", "");
    const path = "/collections/" + name;
    await this.request("/collections", "POST", JSON.stringify({ name, fields, token_separators }));
    try {
      const rows = [
        { id: "manifest", category: "manifest", fingerprint: p.fingerprint },
        ...p.documents.map((d) => ({ ...d, category: "observation", fingerprint: p.fingerprint })),
      ];
      for (let i = 0; i < rows.length; i += 200) {
        const batch = rows.slice(i, i + 200);
        const result = await this.request(
          path + "/documents/import?action=create",
          "POST",
          batch.map((r) => JSON.stringify(r)).join("\n"),
        );
        const lines = (await result!.text()).trim().split("\n");
        if (
          lines.length !== batch.length ||
          lines.some((line) => JSON.parse(line).success !== true)
        )
          throw Error("Incomplete Typesense import");
      }
      if (!(await this.check(name, p))) throw Error("Typesense verification failed");
    } catch (error) {
      await this.request(path, "DELETE").catch(() => undefined);
      throw error;
    }
    // A lost response can follow a successful switch. Never delete the new target here.
    await this.request("/aliases/" + p.scope, "PUT", JSON.stringify({ collection_name: name }));
    // The new index is live. The next rebuild removes what this cleanup leaves behind.
    await this.cleanup(p.scope, name, previous).catch(() => undefined);
  }

  private async cleanup(scope: string, name: string, previous: string | null) {
    const response = await this.request("/collections?exclude_fields=fields");
    const all = z
      .array(z.object({ name: z.string(), created_at: z.number() }))
      .parse(await response!.json());
    const own = all.find((c) => c.name === name);
    const pattern = new RegExp("^" + scope + "_[a-f0-9]{32}$");
    for (const c of all) {
      if (c.name === name || !pattern.test(c.name)) continue;
      const orphan = own !== undefined && own.created_at - c.created_at > ORPHAN_AGE_SECONDS;
      if (c.name === previous || orphan)
        await this.request("/collections/" + c.name, "DELETE", undefined, true);
    }
  }

  async search(p: Projection, q: string, history = false, page = 1) {
    if (!q.trim() || !Number.isSafeInteger(page) || page < 1)
      throw Error("Invalid search query or page");
    const name = await this.collection(p);
    if (!name || !(await this.check(name, p))) throw Error("Typesense index missing or stale");
    const params = new URLSearchParams({
      q,
      query_by: "requirement,nodeId,kind,attemptId,observationId,evidenceId,pointer",
      page: String(page),
      per_page: "50",
      filter_by: "category:=observation" + (history ? "" : " && current:=true"),
    });
    const result = z
      .object({ hits: z.array(z.object({ document: z.record(z.string(), z.unknown()) })), found: z.number() })
      .parse(
        await (await this.request("/collections/" + name + "/documents/search?" + params))!.json(),
      );
    const source = new Map(p.documents.map((d) => [d.id, d]));
    const documents = result.hits.map((hit: { document: unknown }) => {
      const { fingerprint, category, ...data } = hit.document as Record<string, unknown>;
      const doc = SearchDocument.parse(data);
      if (
        category !== "observation" ||
        fingerprint !== p.fingerprint ||
        (!history && !doc.current) ||
        !isDeepStrictEqual(doc, source.get(doc.id))
      )
        throw Error("Unexpected Typesense result");
      return doc;
    });
    return { page, found: result.found, documents };
  }
}

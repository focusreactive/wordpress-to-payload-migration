import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { loadHtml } from "#lib/html.ts";
import { readSiteBasePath } from "#lib/site-root.ts";
import { openSnapshotStore, readOnlyClient } from "#lib/snapshot-store/index.ts";
import { SNAPSHOT_DIR } from "#lib/snapshot-store/paths.ts";
import type { SnapshotEntry } from "#lib/snapshot-store/types.ts";
import { normalizeUrl, routeFromUrl } from "#lib/url.ts";

import { buildPageTree, type PageNode } from "./page-tree.ts";

export async function readPageMeta(file: string): Promise<{ title: string | null; description: string | null }> {
  if (!existsSync(file)) return { title: null, description: null };

  const $ = loadHtml(await readFile(file, "utf8"));
  const title = $("head title").first().text().trim();
  const description = $('head meta[name="description"]').attr("content")?.trim() ?? "";

  return { title: title === "" ? null : title, description: description === "" ? null : description };
}

async function pageFilesByRoute(projectPath: string): Promise<Map<string, string>> {
  const basePath = await readSiteBasePath(projectPath);
  const store = await openSnapshotStore(projectPath, readOnlyClient());
  const pages = store.entries().filter((entry) => entry.kind === "page");
  // Different slugs can end up with one file name, and the file holds the page saved last.
  const savedLast = new Map(pages.map((entry) => [entry.paths.raw, entry]));
  const files = new Map<string, string>();

  for (const entry of pages) {
    const saved = savedLast.get(entry.paths.raw);
    if (saved === undefined || saved.http.status >= 400 || pageUrl(saved) !== pageUrl(entry)) continue;
    files.set(routeFromUrl(entry.url, basePath), join(projectPath, SNAPSHOT_DIR, entry.paths.raw));
  }

  return files;
}

// Without the case, like the file name: /About/ is the page /about/ under another spelling.
function pageUrl(entry: SnapshotEntry): string {
  return normalizeUrl(entry.http.finalUrl).toLowerCase();
}

export async function buildPageTreeArtifact(opts: {
  projectPath: string;
  routes: readonly string[];
}): Promise<PageNode[]> {
  const nodes = buildPageTree(opts.routes);
  const files = await pageFilesByRoute(opts.projectPath);

  for (const node of nodes) {
    const file = node.route === null ? undefined : files.get(node.route);
    if (file === undefined) continue;
    const meta = await readPageMeta(file);
    if (meta.title !== null) node.title = meta.title;
    node.metaTitle = meta.title;
    node.metaDescription = meta.description;
  }

  return nodes;
}

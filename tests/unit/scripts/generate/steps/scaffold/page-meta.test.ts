import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildPageTreeArtifact, readPageMeta } from "#generate/steps/scaffold/page-meta.ts";
import { initManifest } from "#lib/manifest/index.ts";
import { openSnapshotStore } from "#lib/snapshot-store/index.ts";

const ABOUT = '<html><head><title>About Acme</title><meta name="description" content="Who we are"></head></html>';

async function pageFile(html: string): Promise<string> {
  const file = join(await mkdtemp(join(tmpdir(), "page-meta-")), "index.html");
  await writeFile(file, html);
  return file;
}

async function projectWithPages(
  sourceUrl: string,
  pages: Record<string, string>,
  responses: Record<string, { status?: number; redirectTo?: string }> = {},
): Promise<string> {
  const projectPath = await mkdtemp(join(tmpdir(), "page-meta-"));
  await initManifest(projectPath, { toolVersion: "0", sourceUrl });
  const store = await openSnapshotStore(projectPath, {
    fetch: (url) => {
      const path = decodeURI(new URL(url).pathname);
      const { status = 200, redirectTo = url } = responses[path] ?? {};
      return Promise.resolve({
        status,
        finalUrl: redirectTo,
        redirectChain: [],
        headers: {},
        body: Buffer.from(`<html><head>${pages[path] ?? ""}</head></html>`),
      });
    },
    setCrawlDelayMs: () => undefined,
  });
  // The probe fetches the source URL first, and the crawl then turns that entry into a page.
  await store.fetchInto(sourceUrl, "probe", { relativePath: "probe/home.html" });
  // Not new URL(path, sourceUrl): that reads //about as a host name.
  for (const path of Object.keys(pages)) await store.fetchInto(new URL(sourceUrl).origin + path, "page");
  return projectPath;
}

describe("readPageMeta", () => {
  it("reads the title and the meta description from the snapshot", async () => {
    expect(await readPageMeta(await pageFile(ABOUT))).toEqual({ title: "About Acme", description: "Who we are" });
  });

  it("returns nulls when the snapshot has no head metadata", async () => {
    expect(await readPageMeta(await pageFile("<html><head></head></html>"))).toEqual({
      title: null,
      description: null,
    });
  });

  it("returns nulls when the snapshot file is missing", async () => {
    expect(await readPageMeta(join(await mkdtemp(join(tmpdir(), "page-meta-")), "index.html"))).toEqual({
      title: null,
      description: null,
    });
  });
});

describe("buildPageTreeArtifact", () => {
  it.each([
    ["at the domain root", "https://e.com/", { home: "/", about: "/about" }],
    ["in a subdirectory", "https://e.com/blog/", { home: "/blog", about: "/blog/about" }],
  ])(
    "takes the metadata of the home page and of another page from their own snapshots %s",
    async (_, sourceUrl, paths) => {
      const projectPath = await projectWithPages(sourceUrl, {
        [paths.home]: '<title>Acme</title><meta name="description" content="We make things">',
        [paths.about]: '<title>About Acme</title><meta name="description" content="Who we are">',
      });

      const nodes = await buildPageTreeArtifact({ projectPath, routes: ["/", "/about"] });

      expect(nodes).toMatchObject([
        { path: "about", title: "About Acme", metaTitle: "About Acme", metaDescription: "Who we are" },
        { path: "home", title: "Acme", metaTitle: "Acme", metaDescription: "We make things" },
      ]);
    },
  );

  it("doesn't give a page the metadata of another one that was saved into the same file", async () => {
    const projectPath = await projectWithPages("https://e.com/", {
      "/news-東京": '<title>Tokyo</title><meta name="description" content="News from Tokyo">',
      "/news-大阪": '<title>Osaka</title><meta name="description" content="News from Osaka">',
    });
    const [tokyo, osaka] = ["/news-東京", "/news-大阪"].map(encodeURI) as [string, string];

    const nodes = await buildPageTreeArtifact({ projectPath, routes: [tokyo, osaka] });

    const byRoute = new Map(nodes.map((node) => [node.route, node]));
    expect(byRoute.get(tokyo)).toMatchObject({ metaTitle: null, metaDescription: null });
    expect(byRoute.get(tokyo)?.title).not.toBe("Osaka");
    expect(byRoute.get(osaka)).toMatchObject({
      title: "Osaka",
      metaTitle: "Osaka",
      metaDescription: "News from Osaka",
    });
  });

  it.each([
    [
      "redirects to it",
      { "//about": { redirectTo: "https://e.com/about/" }, "/about": { redirectTo: "https://e.com/about/" } },
      "//about",
    ],
    ["differs in case", {}, "/About"],
  ])("keeps the metadata of a page when another address %s", async (_, responses, alias) => {
    const html = "<title>About Acme</title>";
    const projectPath = await projectWithPages("https://e.com/", { "/about": html, [alias]: html }, responses);

    const nodes = await buildPageTreeArtifact({ projectPath, routes: ["/about"] });

    expect(nodes[0]).toMatchObject({ title: "About Acme", metaTitle: "About Acme" });
  });

  it("doesn't take the title of an error page", async () => {
    const projectPath = await projectWithPages(
      "https://e.com/blog/",
      { "/blog/about": "<title>Service unavailable</title>" },
      { "/blog/about": { status: 503 } },
    );

    const nodes = await buildPageTreeArtifact({ projectPath, routes: ["/about"] });

    expect(nodes[0]).toMatchObject({ title: "About", metaTitle: null, metaDescription: null });
  });

  it("leaves a route without a snapshot with the slug-derived title", async () => {
    const projectPath = await projectWithPages("https://e.com/", { "/about": "<title>About Acme</title>" });

    const nodes = await buildPageTreeArtifact({ projectPath, routes: ["/gone"] });

    expect(nodes[0]).toMatchObject({ path: "gone", title: "Gone", metaTitle: null, metaDescription: null });
  });

  it("leaves a container node with the slug-derived title and no metadata", async () => {
    const projectPath = await projectWithPages("https://e.com/", { "/team/about": "<title>About the team</title>" });

    const nodes = await buildPageTreeArtifact({ projectPath, routes: ["/team/about"] });

    expect(nodes[0]).toMatchObject({ path: "team", route: null, title: "Team", metaTitle: null });
    expect(nodes[1]).toMatchObject({ path: "team/about", title: "About the team" });
  });
});

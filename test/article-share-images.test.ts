import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import sharp from "sharp";
import { expect, test } from "vitest";

test("article social cards use the cover and fall back for an absent or invalid cover", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "share-cards-"));
  try {
    const publicDir = path.join(root, "public");
    const articles = path.join(root, "content/articles");
    mkdirSync(publicDir);
    mkdirSync(articles, { recursive: true });
    copyFileSync("public/og-default.svg", path.join(publicDir, "og-default.svg"));
    await sharp({
      create: { width: 1200, height: 630, channels: 3, background: "#ef3820" },
    }).webp().toFile(path.join(publicDir, "cover.webp"));
    writeFileSync(path.join(publicDir, "broken.png"), "not an image");
    const fixtures = {
      covered: "coverImage: /cover.webp",
      uncovered: "title: No cover",
      broken: "coverImage: /broken.png",
    };
    for (const [slug, fields] of Object.entries(fixtures)) {
      writeFileSync(path.join(articles, slug + ".mdx"), "---\n" + fields + "\n---\n");
    }
    execFileSync(process.execPath, [path.resolve("scripts/build-article-share-images.mjs")], {
      cwd: root,
      stdio: "pipe",
    });
    const card = (slug: string) => sharp(path.join(publicDir, "article-share", slug + ".jpg"));
    for (const slug of Object.keys(fixtures)) {
      expect(await card(slug).metadata()).toMatchObject({ format: "jpeg", width: 1200, height: 630 });
    }
    const covered = await card("covered").raw().toBuffer();
    const fallback = await card("uncovered").raw().toBuffer();
    expect(covered.equals(fallback)).toBe(false);
    expect((await card("broken").raw().toBuffer()).equals(fallback)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

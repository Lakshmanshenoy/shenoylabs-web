import { mkdir, readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";

import matter from "gray-matter";
import sharp from "sharp";

const articlesDir = path.resolve("content/articles");
const publicDir = await realpath("public");
const outputDir = path.join(publicDir, "article-share");
const width = 1200;
const height = 630;
const fallback = path.join(publicDir, "og-default.svg");
const background = "#0c0a09";

async function localCover(coverImage) {
  if (typeof coverImage !== "string" || !/^\/(?!\/)[^?#]+\.(avif|jpe?g|png|svg|webp)$/i.test(coverImage)) {
    return null;
  }
  const file = await realpath(path.resolve(publicDir, "." + coverImage)).catch(() => null);
  if (!file || !file.startsWith(publicDir + path.sep)) return null;
  return file;
}

function writeCard(source, destination) {
  return sharp(source)
    .rotate()
    .resize(width, height, { fit: "contain", background })
    .flatten({ background })
    .jpeg({ quality: 86, mozjpeg: true })
    .toFile(destination);
}

await mkdir(outputDir, { recursive: true });
for (const filename of (await readdir(articlesDir)).filter((file) => file.endsWith(".mdx"))) {
  const { data } = matter(await readFile(path.join(articlesDir, filename), "utf8"));
  const cover = await localCover(data.coverImage);
  const destination = path.join(outputDir, filename.replace(/\.mdx$/, ".jpg"));
  if (!cover) {
    if (data.coverImage) console.warn(`Using default social image for ${filename}: local cover unavailable`);
    await writeCard(fallback, destination);
    continue;
  }
  try {
    await writeCard(cover, destination);
  } catch (error) {
    console.warn(`Using default social image for ${filename}: ${error.message}`);
    await writeCard(fallback, destination);
  }
}

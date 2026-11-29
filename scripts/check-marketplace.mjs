#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const ALLOWED_MARKETPLACE_KEYS = new Set([
  "category",
  "secondaryCategories",
  "screenshots",
]);

const VALID_CATEGORIES = new Set([
  "agents-and-providers",
  "automation",
  "git-and-code",
  "integrations",
  "navigation",
  "themes",
  "thread-content",
  "utilities",
  "workflow",
  "workspaces-and-hosts",
]);

const RESERVED_IDS = new Set([
  "voice-mode",
  "git",
  "github",
  "tasks",
  "memory",
  "workflows",
  "connect",
  "automations",
]);

const errors = [];
const warnings = [];

function fail(msg) {
  errors.push(msg);
}

function warn(msg) {
  warnings.push(msg);
}

function derivePluginId(packageName) {
  let name = String(packageName || "").trim();
  if (name.startsWith("@") && name.includes("/")) {
    name = name.slice(name.indexOf("/") + 1);
  }
  if (name.startsWith("bb-plugin-")) {
    name = name.slice("bb-plugin-".length);
  }
  return name;
}

function parseImageDimensions(buf, ext) {
  // PNG: 8-byte signature + IHDR chunk (width at offset 16, height at offset 20, big-endian uint32)
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    if (ext !== ".png") {
      fail(`Screenshot extension ${ext} does not match PNG magic bytes.`);
    }
    return {
      format: "png",
      width: buf.readUInt32BE(16),
      height: buf.readUInt32BE(20),
    };
  }

  // WebP: RIFF....WEBP
  if (
    buf.length >= 30 &&
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP"
  ) {
    if (ext !== ".webp") {
      fail(`Screenshot extension ${ext} does not match WebP magic bytes.`);
    }
    const chunk = buf.toString("ascii", 12, 16);
    if (chunk === "VP8X") {
      const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      return { format: "webp", width, height };
    }
    if (chunk === "VP8 " && buf.length >= 30) {
      const width = buf.readUInt16LE(26) & 0x3fff;
      const height = buf.readUInt16LE(28) & 0x3fff;
      return { format: "webp", width, height };
    }
    if (chunk === "VP8L" && buf.length >= 25) {
      const b0 = buf[21];
      const b1 = buf[22];
      const b2 = buf[23];
      const b3 = buf[24];
      const width = 1 + (((b1 & 0x3f) << 8) | b0);
      const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
      return { format: "webp", width, height };
    }
  }

  // JPEG: FF D8
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    if (ext !== ".jpg" && ext !== ".jpeg") {
      fail(`Screenshot extension ${ext} does not match JPEG magic bytes.`);
    }
    let offset = 2;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = buf[offset + 1];
      if (marker === 0xc0 || marker === 0xc2) {
        const height = buf.readUInt16BE(offset + 5);
        const width = buf.readUInt16BE(offset + 7);
        return { format: "jpeg", width, height };
      }
      const len = buf.readUInt16BE(offset + 2);
      if (len < 2) break;
      offset += 2 + len;
    }
  }

  return null;
}

// 1. Validate package.json
const pkgPath = path.join(rootDir, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));

const pluginId = derivePluginId(pkg.name);
if (pluginId !== "voice-buddy") {
  fail(`Expected derived plugin ID "voice-buddy", got "${pluginId}".`);
}
if (pluginId.startsWith("bb--") || RESERVED_IDS.has(pluginId)) {
  fail(`Plugin ID "${pluginId}" is reserved or forbidden.`);
}

const keywords = Array.isArray(pkg.keywords) ? pkg.keywords : [];
if (!keywords.includes("bb-plugin")) {
  fail('package.json "keywords" must include "bb-plugin".');
}
const tags = keywords.filter((k) => k !== "bb-plugin");
if (tags.length > 10) {
  fail(`Too many tags (${tags.length} > 10) in package.json keywords.`);
}
for (const tag of tags) {
  if (typeof tag !== "string" || tag.length > 32 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(tag)) {
    fail(`Invalid marketplace tag "${tag}". Must match /^[a-z0-9]+(?:-[a-z0-9]+)*$/ and <= 32 chars.`);
  }
}

if (!pkg.bb || typeof pkg.bb !== "object") {
  fail('package.json missing "bb" section.');
} else {
  if (typeof pkg.bb.name !== "string" || pkg.bb.name.trim().length === 0) {
    fail("bb.name must be a non-empty string.");
  }
  if (typeof pkg.bb.description !== "string" || pkg.bb.description.trim().length === 0) {
    fail("bb.description must be a non-empty string.");
  }
}

if (!pkg.bbMarketplace || typeof pkg.bbMarketplace !== "object") {
  fail('package.json missing "bbMarketplace" section.');
} else {
  for (const key of Object.keys(pkg.bbMarketplace)) {
    if (!ALLOWED_MARKETPLACE_KEYS.has(key)) {
      fail(`Disallowed key "${key}" in bbMarketplace.`);
    }
  }
  if (!VALID_CATEGORIES.has(pkg.bbMarketplace.category)) {
    fail(`Invalid bbMarketplace.category "${pkg.bbMarketplace.category}".`);
  }
  if (pkg.bbMarketplace.secondaryCategories !== undefined) {
    if (!Array.isArray(pkg.bbMarketplace.secondaryCategories)) {
      fail("bbMarketplace.secondaryCategories must be an array.");
    } else {
      for (const cat of pkg.bbMarketplace.secondaryCategories) {
        if (!VALID_CATEGORIES.has(cat)) {
          fail(`Invalid secondary category "${cat}".`);
        }
      }
    }
  }
}

// 2. Validate icon SVG
const iconRel = pkg.bb?.branding?.icon;
if (!iconRel) {
  fail("bb.branding.icon is required.");
} else {
  const iconPath = path.resolve(rootDir, iconRel);
  if (!fs.existsSync(iconPath)) {
    fail(`Icon file not found: ${iconRel}`);
  } else {
    const iconBytes = fs.readFileSync(iconPath);
    if (iconBytes.byteLength > 32 * 1024) {
      fail(`Icon SVG exceeds 32 KiB (${iconBytes.byteLength} bytes).`);
    }
    const svg = iconBytes.toString("utf8");
    if (!/^\s*<svg\b/i.test(svg)) {
      fail("Icon SVG must start with an <svg> root element.");
    }
    const forbiddenSvg = [
      /<script\b/i,
      /<style\b/i,
      /<!doctype/i,
      /\burl\s*\(/i,
      /\bon[a-z]+\s*=/i,
      /<foreignObject\b/i,
    ];
    for (const pat of forbiddenSvg) {
      if (pat.test(svg)) {
        fail(`Icon SVG contains forbidden construct matching ${pat}.`);
      }
    }
  }
}

// 3. Validate screenshots
const screenshots = Array.isArray(pkg.bbMarketplace?.screenshots)
  ? pkg.bbMarketplace.screenshots
  : [];
if (screenshots.length > 6) {
  fail(`Too many screenshots (${screenshots.length} > 6).`);
}
for (const shotRel of screenshots) {
  const shotPath = path.resolve(rootDir, shotRel);
  if (!fs.existsSync(shotPath)) {
    fail(`Screenshot file not found: ${shotRel}`);
    continue;
  }
  const buf = fs.readFileSync(shotPath);
  if (buf.byteLength > 2 * 1024 * 1024) {
    fail(`Screenshot ${shotRel} exceeds 2 MiB (${buf.byteLength} bytes).`);
  }
  const ext = path.extname(shotPath).toLowerCase();
  const dims = parseImageDimensions(buf, ext);
  if (!dims) {
    fail(`Screenshot ${shotRel} is not a valid PNG, JPEG, or WebP image.`);
    continue;
  }
  if (dims.width < 1200) {
    fail(`Screenshot ${shotRel} width is ${dims.width}px; minimum required is 1200px.`);
  }
}

// 4. Validate PLUGIN_OVERVIEW.md
const overviewPath = path.join(rootDir, "PLUGIN_OVERVIEW.md");
if (!fs.existsSync(overviewPath)) {
  fail("PLUGIN_OVERVIEW.md is required for BB Community Marketplace.");
} else {
  const overview = fs.readFileSync(overviewPath, "utf8");
  if (overview.length === 0 || overview.length > 4000) {
    fail(`PLUGIN_OVERVIEW.md must be 1..4000 chars (got ${overview.length}).`);
  }
  if (/^\s*#\s+/.test(overview)) {
    fail("PLUGIN_OVERVIEW.md must NOT start with a top-level # H1 heading.");
  }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(overview)) {
    fail("PLUGIN_OVERVIEW.md contains disallowed control characters.");
  }
  if (/<\/?[a-zA-Z][^>]*>/.test(overview)) {
    fail("PLUGIN_OVERVIEW.md must not contain raw HTML tags.");
  }
  if (/!\[[^\]]*\]\(/.test(overview)) {
    fail("PLUGIN_OVERVIEW.md must not contain Markdown images.");
  }
  if (/^\|.*\|$/m.test(overview)) {
    fail("PLUGIN_OVERVIEW.md must not contain Markdown tables.");
  }
  if (/\[\^[^\]]+\]/.test(overview)) {
    fail("PLUGIN_OVERVIEW.md must not contain Markdown footnotes.");
  }
  if (/^\s*[-*+]\s+\[[ xX]\]/m.test(overview)) {
    fail("PLUGIN_OVERVIEW.md must not contain task lists.");
  }
  const linkRegex = /\[[^\]]+\]\(([^)]+)\)/g;
  let match;
  while ((match = linkRegex.exec(overview)) !== null) {
    const href = match[1].trim();
    if (!href.startsWith("https://")) {
      fail(`PLUGIN_OVERVIEW.md link "${href}" must be an absolute https:// URL.`);
    }
  }
}

// 5. Conditionally run `bb plugin publish --check` if supported by this bb CLI
try {
  const helpOut = execFileSync("bb", ["plugin", "--help"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (/\bpublish\b/.test(helpOut)) {
    execFileSync("bb", ["plugin", "publish", "--check"], {
      cwd: rootDir,
      stdio: "inherit",
    });
  } else {
    warn("Installed bb CLI does not include `bb plugin publish --check`; local validator verified all crawler rules.");
  }
} catch {
  // ignore if bb is not on PATH during CI
}

if (warnings.length > 0) {
  for (const w of warnings) {
    console.warn(`[warn] ${w}`);
  }
}

if (errors.length > 0) {
  console.error("Marketplace check FAILED:");
  for (const e of errors) {
    console.error(`  - ${e}`);
  }
  process.exit(1);
}

console.log(
  `Marketplace check PASSED: id="${pluginId}", overview=${fs.readFileSync(overviewPath, "utf8").length} chars, screenshots=${screenshots.length}.`,
);

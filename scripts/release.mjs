// Publishes a new version of RemoteControl to GitHub Releases (DiaSy24/RemoteControl):
// bumps the version (or uses current with `current`), runs checks & tests,
// builds the web PWA + Electron host + Windows NSIS installer, generates
// latest.yml, uploads the installer + .blockmap + latest.yml to a draft
// GitHub Release, verifies all assets, publishes it, and pushes code + tag.
//
// Usage:
//   npm run release -- [patch|minor|major|current] [--notes "Ne değişti"] [--dry]

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const hostDir = join(root, "packages", "host");
const REPO = "DiaSy24/RemoteControl";

const args = process.argv.slice(2);
const bump = args.find((a) => ["patch", "minor", "major", "current"].includes(a)) ?? "patch";
const dry = args.includes("--dry");
const notesIndex = args.indexOf("--notes");
const notesFileIndex = args.indexOf("--notes-file");
const notesArg =
  notesIndex >= 0
    ? args[notesIndex + 1]
    : notesFileIndex >= 0
      ? readFileSync(args[notesFileIndex + 1], "utf-8").trim() || undefined
      : undefined;

function fail(message) {
  console.error(`\n✖ ${message}`);
  process.exit(1);
}

function out(cmd, cmdArgs, options = {}) {
  return execFileSync(cmd, cmdArgs, { cwd: root, encoding: "utf-8", ...options }).trim();
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function ghOut(cmdArgs, attempts = 4) {
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try {
      return out("gh", cmdArgs);
    } catch (err) {
      lastErr = err;
      const msg = String(err?.stderr || err?.message || "");
      if (/not found|HTTP 404|already exists/i.test(msg) || i === attempts) throw err;
      const wait = 3000 * i;
      console.warn(`\n⚠ GitHub isteği başarısız (${i}/${attempts}); ${wait / 1000} sn sonra yeniden deneniyor...`);
      sleepMs(wait);
    }
  }
  throw lastErr;
}

function run(cmd, cmdArgs, options = {}) {
  console.log(`\n$ ${cmd} ${cmdArgs.join(" ")}`);
  const result = spawnSync(cmd, cmdArgs, {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32",
    ...options,
  });
  if (result.status !== 0) {
    throw new Error(`${cmd} ${cmdArgs[0] ?? ""} başarısız oldu (çıkış kodu ${result.status}).`);
  }
}

function ghRun(cmdArgs, attempts = 4) {
  for (let i = 1; i <= attempts; i++) {
    try {
      run("gh", cmdArgs, { shell: false });
      return;
    } catch (err) {
      if (i === attempts) throw err;
      const wait = 3000 * i;
      console.warn(`\n⚠ GitHub yüklemesi başarısız (${i}/${attempts}); ${wait / 1000} sn sonra yeniden deneniyor...`);
      sleepMs(wait);
    }
  }
}

function writeLatestYml(releaseDir, version) {
  const exeName = `RemoteControl-Setup-${version}.exe`;
  const exePath = join(releaseDir, exeName);
  const sha512 = createHash("sha512").update(readFileSync(exePath)).digest("base64");
  const { size } = statSync(exePath);
  const yml = [
    `version: ${version}`,
    "files:",
    `  - url: ${exeName}`,
    `    sha512: ${sha512}`,
    `    size: ${size}`,
    `path: ${exeName}`,
    `sha512: ${sha512}`,
    `releaseDate: '${new Date().toISOString()}'`,
    "",
  ].join("\n");
  writeFileSync(join(releaseDir, "latest.yml"), yml, "utf-8");
}

function pruneInstallers(releaseDir, keep = 3) {
  if (!existsSync(releaseDir)) return { removed: 0, bytes: 0 };
  const installers = readdirSync(releaseDir)
    .filter((f) => /^RemoteControl-Setup-.*\.exe$/i.test(f))
    .map((name) => {
      const full = join(releaseDir, name);
      return { name, full, mtime: statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);

  let removed = 0;
  let bytes = 0;
  for (const item of installers.slice(keep)) {
    for (const target of [item.full, `${item.full}.blockmap`]) {
      if (existsSync(target)) {
        bytes += statSync(target).size;
        rmSync(target, { force: true });
        removed++;
      }
    }
  }
  return { removed, bytes };
}

function nextVersion(version, kind) {
  if (kind === "current") return version;
  const [major, minor, patch] = version.split(".").map(Number);
  if (kind === "major") return `${major + 1}.0.0`;
  if (kind === "minor") return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

function setVersion(file, version) {
  const text = readFileSync(file, "utf-8");
  writeFileSync(file, text.replace(/("version":\s*")[^"]+(")/, `$1${version}$2`));
}

function readDotEnvSignalUrl() {
  if (process.env.RC_SIGNAL_URL?.trim()) return process.env.RC_SIGNAL_URL.trim();
  const envFile = join(root, ".env");
  if (!existsSync(envFile)) return "";
  for (const line of readFileSync(envFile, "utf-8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = trimmed.match(/^RC_SIGNAL_URL\s*=\s*(.+)$/);
    if (match) return match[1].trim().replace(/^["']|["']$/g, "");
  }
  return "";
}

// ---- preflight checks ----

const embeddedSignalUrl = readDotEnvSignalUrl();
if (!embeddedSignalUrl) {
  fail("Kök dizindeki .env dosyasında (veya ortamda) RC_SIGNAL_URL tanımlı değil. Gömülü Cloudflare adresi olmadan yayın yapılamaz.");
}

if (!dry && out("git", ["status", "--porcelain"])) {
  fail("Git ağacında commit edilmemiş değişiklikler var. Önce commit edin (veya Guncelle-ve-Yayinla.bat kullanın).");
}

if (!dry) {
  try {
    out("gh", ["auth", "token"]);
  } catch {
    fail("gh CLI'da oturum yok: `gh auth login`.");
  }
  try {
    ghOut(["repo", "view", REPO, "--json", "name"]);
  } catch {
    fail(`${REPO} deposu bulunamadı veya GitHub'a ulaşılamadı.`);
  }
}

// ---- version ----

const hostPkgFile = join(hostDir, "package.json");
const rootPkgFile = join(root, "package.json");
const current = JSON.parse(readFileSync(hostPkgFile, "utf-8")).version;
const version = nextVersion(current, bump);
const tag = `v${version}`;
const bumped = version !== current;
console.log(`RemoteControl ${current} → ${version}${dry ? " (deneme: yüklenmeyecek)" : ""}`);

let lastTag = "";
try {
  lastTag = out("git", ["describe", "--tags", "--abbrev=0", "--match", "v*"]);
} catch {
  // first release
}

let autoNotes = "";
try {
  autoNotes = out("git", [
    "log",
    "--pretty=format:• %s",
    "--no-merges",
    ...(lastTag ? [`${lastTag}..HEAD`] : ["-n", "20"]),
  ])
    .split("\n")
    .filter((line) => line && !/^• v\d+\.\d+\.\d+$/.test(line))
    .join("\n");
} catch {
  // ignore
}
const notes = notesArg ?? autoNotes;

if (bumped) {
  setVersion(hostPkgFile, version);
  setVersion(rootPkgFile, version);
}

function releaseState() {
  try {
    return ghOut(["release", "view", tag, "--repo", REPO, "--json", "isDraft", "--jq", ".isDraft"]) === "true"
      ? "draft"
      : "published";
  } catch (err) {
    const msg = String(err?.stderr || err?.message || "");
    if (/not found|HTTP 404/i.test(msg)) return undefined;
    throw err;
  }
}

// ---- build and upload ----

const releaseDir = join(hostDir, "release");
const exeName = `RemoteControl-Setup-${version}.exe`;
const blockmapName = `${exeName}.blockmap`;
const uploadNames = [exeName, blockmapName, "latest.yml"];

let draftMade = false;
try {
  run("npm", ["run", "typecheck"]);
  run("npm", ["run", "test"]);
  run("npm", ["run", "build:web"]);
  if (!dry) {
    run("npm", ["run", "deploy:signal"]);
  }
  run("npm", ["run", "build:host"]);
  run("npx", ["electron-builder", "--win", "--publish", "never"], { cwd: hostDir });
  writeLatestYml(releaseDir, version);

  if (!dry) {
    const existing = releaseState();
    if (existing === "published") throw new Error(`${tag} GitHub'da zaten yayında.`);
    if (!existing) {
      ghOut(["release", "create", tag, "--repo", REPO, "--draft", "--title", `RemoteControl ${tag}`, "--notes", ""]);
      draftMade = true;
    }
    for (const name of uploadNames) {
      const assetPath = join(releaseDir, name);
      if (!existsSync(assetPath)) throw new Error(`Kurulum dosyası bulunamadı: ${assetPath}`);
      ghRun(["release", "upload", tag, assetPath, "--repo", REPO, "--clobber"]);
    }
  }
} catch (err) {
  if (bumped) {
    setVersion(hostPkgFile, current);
    setVersion(rootPkgFile, current);
  }
  if (draftMade) {
    try {
      ghOut(["release", "delete", tag, "--repo", REPO, "--yes"], 3);
    } catch {
      console.warn(`Taslak ${tag} silinemedi; GitHub'dan elle silin.`);
    }
  }
  fail(`${err.message}${bumped ? `\nSürüm ${current} olarak geri alındı.` : ""}`);
}

{
  const { removed, bytes } = pruneInstallers(releaseDir, 3);
  if (removed) {
    console.log(`\nEski kurulum dosyaları temizlendi: ${removed} dosya (${(bytes / 1e6).toFixed(1)} MB).`);
  }
}

if (dry) {
  if (bumped) {
    setVersion(hostPkgFile, current);
    setVersion(rootPkgFile, current);
  }
  console.log(`\n✔ Deneme derlemesi hazır: packages/host/release/${exeName}`);
  process.exit(0);
}

// Verify all required updater assets exist before publishing
const assets = ghOut([
  "release",
  "view",
  tag,
  "--repo",
  REPO,
  "--json",
  "assets",
  "--jq",
  ".assets[].name",
]).split(/\r?\n/);
const missing = uploadNames.filter((name) => !assets.includes(name));
if (missing.length) {
  if (bumped) {
    setVersion(hostPkgFile, current);
    setVersion(rootPkgFile, current);
  }
  try {
    ghOut(["release", "delete", tag, "--repo", REPO, "--yes"], 3);
  } catch {
    console.warn(`Taslak ${tag} silinemedi; GitHub'dan elle silin.`);
  }
  fail(`Yüklemede eksik kaldı: ${missing.join(", ")}. Taslak silindi; yeniden deneyin.`);
}

// Commit, tag, and push BEFORE publishing the GitHub Release so GitHub binds
// the release to the exact version-bump commit instead of auto-creating the tag
// on the previous commit (which caused `git push origin <tag>` to be rejected).
if (bumped) {
  out("git", ["add", "package.json", "packages/host/package.json"]);
  out("git", ["commit", "-m", tag]);
}

out("git", ["tag", "-f", tag]);

try {
  run("git", ["push", "origin", "HEAD"]);
  run("git", ["push", "origin", tag]);
  console.log(`\n✔ Kaynak kod ve etiket GitHub'a gönderildi: https://github.com/${REPO}`);
} catch (err) {
  console.warn(`\n⚠ Git push başarısız: ${err.message}\n  Elle: git push origin HEAD --tags`);
}

// Publish release with release notes
const dir = mkdtempSync(join(tmpdir(), "rc-notes-"));
const file = join(dir, "notes.md");
writeFileSync(file, notes || `RemoteControl ${tag}`);
try {
  ghOut(["release", "edit", tag, "--repo", REPO, "--draft=false", "--latest", "--notes-file", file]);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n✔ ${tag} yayınlandı: https://github.com/${REPO}/releases/tag/${tag}`);
console.log("  Kurulu RemoteControl uygulamaları güncellemeyi otomatik olarak algılayacaktır.");

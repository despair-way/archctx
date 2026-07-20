import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const LICENSE_FILE_NAMES = ["LICENSE", "LICENSE.md", "LICENSE.txt", "COPYING"];

/**
 * Generates notices only for packages whose source files were included in the
 * metafile from the bundle build that produced the plugin artifact.
 */
export async function createThirdPartyNotices({ metafile, repositoryRoot }) {
  const packageRoots = bundledPackageRoots(metafile, repositoryRoot);
  const packages = await Promise.all(
    packageRoots.map(packageRoot => readPackageNotice(packageRoot, repositoryRoot))
  );
  packages.sort(comparePackages);

  return { packages, notices: renderNotices(packages) };
}

export async function generateThirdPartyNotices({ metafile, repositoryRoot, outputFile }) {
  const { packages, notices } = await createThirdPartyNotices({ metafile, repositoryRoot });
  await mkdir(dirname(outputFile), { recursive: true });
  await writeFile(outputFile, notices, "utf8");

  return packages;
}

function bundledPackageRoots(metafile, repositoryRoot) {
  if (!metafile || typeof metafile !== "object" || !metafile.inputs) {
    throw new Error("Cannot generate third-party notices without esbuild metafile inputs.");
  }

  const packageRoots = new Set();
  for (const inputPath of Object.keys(metafile.inputs)) {
    const packageRoot = packageRootForInput(inputPath, repositoryRoot);
    if (packageRoot) {
      packageRoots.add(packageRoot);
    }
  }

  return [...packageRoots].sort(compareStrings);
}

function packageRootForInput(inputPath, repositoryRoot) {
  const absoluteInputPath = isAbsolute(inputPath)
    ? inputPath
    : resolve(repositoryRoot, inputPath);
  const parts = absoluteInputPath.split(sep);
  const nodeModulesIndex = parts.lastIndexOf("node_modules");
  if (nodeModulesIndex === -1) {
    return undefined;
  }

  const firstPackagePart = parts[nodeModulesIndex + 1];
  if (!firstPackagePart) {
    throw new Error("Cannot identify bundled package from esbuild input: UNKNOWN.");
  }
  const packagePartCount = firstPackagePart.startsWith("@") ? 2 : 1;
  if (!parts[nodeModulesIndex + packagePartCount]) {
    throw new Error("Cannot identify bundled package from esbuild input: UNKNOWN.");
  }

  return parts.slice(0, nodeModulesIndex + packagePartCount + 1).join(sep);
}

async function readPackageNotice(packageRoot, repositoryRoot) {
  let packageMetadata;
  try {
    packageMetadata = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8"));
  } catch (error) {
    throw new Error(
      `Cannot read metadata for bundled package ${packageRootLabel(packageRoot, repositoryRoot)}: ${safeErrorCode(error)}.`
    );
  }

  const label = packageLabel(packageMetadata, packageRoot, repositoryRoot);
  if (typeof packageMetadata.name !== "string" || packageMetadata.name.length === 0) {
    throw new Error(`Bundled package ${label} has insufficient licensing information: missing name.`);
  }
  if (typeof packageMetadata.version !== "string" || packageMetadata.version.length === 0) {
    throw new Error(`Bundled package ${label} has insufficient licensing information: missing version.`);
  }
  if (typeof packageMetadata.license !== "string" || packageMetadata.license.trim().length === 0) {
    throw new Error(`Bundled package ${label} has insufficient licensing information: missing license.`);
  }

  const license = await readFirstLicense(packageRoot, label);
  return {
    name: packageMetadata.name,
    version: packageMetadata.version,
    license: packageMetadata.license.trim(),
    root: packageRoot,
    licenseText: normalizeLicenseText(license)
  };
}

function packageLabel(packageMetadata, packageRoot, repositoryRoot) {
  if (typeof packageMetadata?.name === "string" && packageMetadata.name.length > 0) {
    return packageMetadata.version ? `${packageMetadata.name}@${packageMetadata.version}` : packageMetadata.name;
  }
  return packageRootLabel(packageRoot, repositoryRoot);
}

function packageRootLabel(packageRoot, repositoryRoot) {
  const packageRootRelativePath = relative(repositoryRoot, packageRoot);
  return packageRootRelativePath && !packageRootRelativePath.startsWith("..")
    ? packageRootRelativePath
    : "node_modules/unknown-package";
}

async function readFirstLicense(packageRoot, label) {
  for (const fileName of LICENSE_FILE_NAMES) {
    try {
      return await readFile(join(packageRoot, fileName), "utf8");
    } catch (error) {
      if (error && typeof error === "object" && error.code === "ENOENT") {
        continue;
      }
      throw new Error(
        `Cannot read ${fileName} for bundled package ${label}: ${safeErrorCode(error)}.`
      );
    }
  }

  throw new Error(
    `Bundled package ${label} has insufficient licensing information: missing ${LICENSE_FILE_NAMES.join(", ")}.`
  );
}

function safeErrorCode(error) {
  const code = error && typeof error === "object" ? error.code : undefined;
  return typeof code === "string" && /^[A-Z\d_]+$/u.test(code) ? code : "UNKNOWN";
}

function normalizeLicenseText(text) {
  return `${text.replace(/\r\n?/gu, "\n").replace(/[\t ]+$/gmu, "").replace(/\n+$/u, "")}\n`;
}

function comparePackages(left, right) {
  return (
    compareStrings(left.name, right.name) ||
    compareStrings(left.version, right.version) ||
    compareStrings(left.root, right.root)
  );
}

function compareStrings(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function renderNotices(packages) {
  const licenseTexts = new Map();
  for (const packageNotice of packages) {
    const hash = sha256(packageNotice.licenseText);
    const entry = licenseTexts.get(hash) ?? { text: packageNotice.licenseText, packages: [] };
    entry.packages.push(packageNotice);
    licenseTexts.set(hash, entry);
    packageNotice.licenseHash = hash;
  }

  const lines = [
    "# Third-Party Notices",
    "",
    "This file is generated from the dependency source files included in `plugins/archctx/mcp/archctx.mjs`.",
    "",
    "| Package | Version | License | License text |",
    "| --- | --- | --- | --- |"
  ];
  for (const packageNotice of packages) {
    lines.push(
      `| \`${packageNotice.name}\` | \`${packageNotice.version}\` | ${packageNotice.license} | [SHA-256: \`${packageNotice.licenseHash}\`](#license-${packageNotice.licenseHash}) |`
    );
  }

  lines.push("", "## Full License Texts");
  for (const [hash, entry] of [...licenseTexts.entries()].sort(([left], [right]) => compareStrings(left, right))) {
    entry.packages.sort(comparePackages);
    lines.push(
      "",
      `### License \`${hash}\``,
      "",
      `Used by: ${entry.packages.map(packageNotice => `\`${packageNotice.name}@${packageNotice.version}\``).join(", ")}.`,
      "",
      fencedText(entry.text)
    );
  }

  return `${lines.join("\n")}\n`;
}

function fencedText(text) {
  const longestBacktickRun = Math.max(
    0,
    ...[...text.matchAll(/`+/gu)].map(match => match[0].length)
  );
  const fence = "`".repeat(longestBacktickRun + 3);
  return `${fence}text\n${text}${fence}`;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

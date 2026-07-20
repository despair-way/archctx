import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { createThirdPartyNotices } from "./generate-third-party-notices.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outputFile = resolve(
  repositoryRoot,
  "plugins",
  "archctx",
  "mcp",
  "archctx.mjs"
);
const noticesFiles = [
  resolve(repositoryRoot, "THIRD_PARTY_NOTICES.md"),
  resolve(repositoryRoot, "plugins", "archctx", "THIRD_PARTY_NOTICES.md")
];

const result = await build({
  absWorkingDir: repositoryRoot,
  entryPoints: ["src/mcp/main.ts"],
  outfile: outputFile,
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  target: "node24",
  sourcemap: false,
  legalComments: "eof",
  minify: false,
  treeShaking: true,
  metafile: true,
  logLevel: "info"
});

const { notices } = await createThirdPartyNotices({
  metafile: result.metafile,
  repositoryRoot
});
const bundle = result.outputFiles.find(file => file.path === outputFile);
if (!bundle) {
  throw new Error("esbuild did not return the plugin bundle output.");
}
const normalizedBundle = bundle.text.replace(/[\t ]+$/gm, "");

await mkdir(dirname(outputFile), { recursive: true });
await Promise.all([
  writeFile(outputFile, normalizedBundle, "utf8"),
  ...noticesFiles.map(noticesFile => writeFile(noticesFile, notices, "utf8"))
]);

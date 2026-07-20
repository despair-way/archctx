import { mkdir, realpath, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AllowedRoots } from "../../src/core/security/allowed-roots.js";
import {
  createTemporaryDirectory,
  removeTemporaryDirectory
} from "../helpers/temporary-directory.js";

describe("AllowedRoots", () => {
  const temporaryDirectories: string[] = [];

  afterEach(async () => {
    await Promise.all(temporaryDirectories.splice(0).map(removeTemporaryDirectory));
  });

  it("allows exact roots and descendants but rejects sibling-prefix paths", async () => {
    const base = await createTemporaryDirectory(join(tmpdir(), "archctx-roots-"));
    temporaryDirectories.push(base);
    const allowed = join(base, "services");
    const child = join(allowed, "notification-service");
    const siblingPrefix = join(base, "services-secret");
    await Promise.all([
      mkdir(child, { recursive: true }),
      mkdir(siblingPrefix, { recursive: true })
    ]);
    const guard = new AllowedRoots(allowed);

    await expect(guard.assertAllowed(allowed)).resolves.toBeUndefined();
    await expect(guard.assertAllowed(child)).resolves.toBeUndefined();
    await expect(guard.assertAllowed(siblingPrefix)).rejects.toMatchObject({
      code: "PATH_NOT_ALLOWED"
    });
  });

  it("supports multiple roots and resolves symlinks before checking", async () => {
    const base = await createTemporaryDirectory(join(tmpdir(), "archctx-roots-"));
    temporaryDirectories.push(base);
    const first = join(base, "first");
    const second = join(base, "second");
    const outside = join(base, "outside");
    const linkInside = join(base, "link-inside");
    const linkOutside = join(base, "link-outside");
    await Promise.all([
      mkdir(first),
      mkdir(second),
      mkdir(outside)
    ]);
    await symlink(second, linkInside, "dir");
    await symlink(outside, linkOutside, "dir");
    const guard = new AllowedRoots(`${first}${delimiter}${second}`);

    await expect(guard.assertAllowed(linkInside)).resolves.toBeUndefined();
    await expect(guard.assertAllowed(linkOutside)).rejects.toMatchObject({
      code: "PATH_NOT_ALLOWED"
    });
  });

  it("checks explicit paths before resolution and rejects symlink escapes without paths", async () => {
    const base = await createTemporaryDirectory(join(tmpdir(), "archctx-roots-"));
    temporaryDirectories.push(base);
    const allowed = join(base, "allowed");
    const outside = join(base, "outside");
    const escape = join(allowed, "escape");
    await Promise.all([mkdir(allowed), mkdir(outside)]);
    await symlink(outside, escape, "dir");
    const guard = new AllowedRoots(allowed);

    await expect(guard.assertPathAllowed(escape)).rejects.toMatchObject({
      code: "PATH_NOT_ALLOWED",
      details: {}
    });
    await expect(guard.assertAllowed(escape)).rejects.toMatchObject({
      code: "PATH_NOT_ALLOWED",
      details: {}
    });
    await expect(guard.assertPathAllowed(outside)).rejects.toMatchObject({
      code: "PATH_NOT_ALLOWED",
      details: {}
    });
    try {
      await guard.assertAllowed(escape);
    } catch (error) {
      expect((error as Error).message).not.toContain(escape);
      expect((error as Error).message).not.toContain(outside);
    }
  });

  it("returns the canonical authorized explicit path", async () => {
    const base = await createTemporaryDirectory(join(tmpdir(), "archctx-roots-"));
    temporaryDirectories.push(base);
    const allowed = join(base, "allowed");
    const target = join(allowed, "target");
    const alias = join(allowed, "alias");
    await mkdir(target, { recursive: true });
    await symlink(target, alias, "dir");

    await expect(new AllowedRoots(allowed).assertPathAllowed(alias)).resolves.toBe(
      await realpath(target)
    );
  });

  it("treats an unset value as unrestricted and an empty value as deny-all", async () => {
    const root = await createTemporaryDirectory(join(tmpdir(), "archctx-roots-"));
    temporaryDirectories.push(root);

    await expect(new AllowedRoots(undefined).assertAllowed(root)).resolves.toBeUndefined();
    await expect(new AllowedRoots("").assertAllowed(root)).rejects.toMatchObject({
      code: "PATH_NOT_ALLOWED"
    });
  });
});

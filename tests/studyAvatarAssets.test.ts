import { expect, it } from "vitest";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetResponse } from "../src/main/officeAssets";

const study = "golfinho-asset://office/study/avatars/";

it("serves only external study models and texture files through the study route", async () => {
  const root = await mkdtemp(join(tmpdir(), "golfinho-study-"));
  try {
    const publicRoot = join(root, "public");
    const installed = join(root, "installed");
    await mkdir(join(publicRoot, "avatars", "gta_tex", "male", "face"), { recursive: true });
    await mkdir(join(installed, "study", "avatars"), { recursive: true });
    await writeFile(join(publicRoot, "avatars", "gta_male.glb"), "study model");
    await writeFile(join(publicRoot, "avatars", "gta_tex", "male", "face", "whi_1.webp"), "face texture");
    await writeFile(join(publicRoot, "avatars", "paris.glb"), "other model");
    await writeFile(join(installed, "study", "avatars", "gta_male.glb"), "installed file");

    const model = await assetResponse(installed, study + "gta_male.glb", publicRoot);
    expect(model.status).toBe(200);
    expect(model.headers.get("content-type")).toBe("model/gltf-binary");
    expect(await model.text()).toBe("study model");
    const texture = await assetResponse(installed, study + "gta_tex/male/face/whi_1.webp", publicRoot);
    expect(texture.headers.get("content-type")).toBe("image/webp");
    expect(await texture.text()).toBe("face texture");
    expect(await (await assetResponse(installed, study + "availability.json", publicRoot)).json())
      .toEqual({ male: true, female: false });
    expect(await (await assetResponse(installed, study + "availability.json")).json())
      .toEqual({ male: false, female: false });

    for (const path of ["paris.glb", "gta_tex%2F..%2F..%2Fprivate.webp", "gta_tex%5Cmale%5Cwhi_1.webp"]) {
      expect((await assetResponse(installed, study + path, publicRoot)).status).toBe(404);
    }
    expect((await assetResponse(installed, study + "gta_male.glb")).status).toBe(404);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.skipIf(process.platform === "win32")("keeps study requests inside the configured public folder", async () => {
  const root = await mkdtemp(join(tmpdir(), "golfinho-study-"));
  try {
    const publicRoot = join(root, "public");
    await mkdir(join(publicRoot, "avatars"), { recursive: true });
    await writeFile(join(root, "private.glb"), "private");
    await symlink(join(root, "private.glb"), join(publicRoot, "avatars", "gta_male.glb"));
    expect((await assetResponse(root, study + "gta_male.glb", publicRoot)).status).toBe(404);
    expect(await (await assetResponse(root, study + "availability.json", publicRoot)).json())
      .toEqual({ male: false, female: false });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

import { execFileSync } from "node:child_process";
import { copyFile, cp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Data, NtExecutable, NtExecutableResource, Resource } from "resedit";

const product = "OliverCode";
const bundle = "app.olivercode.desktop";
function plist(dir: string, values: Record<string, string>) {
  const path = join(dir, "Contents/Info.plist");
  for (const [key, value] of Object.entries(values))
    execFileSync("/usr/bin/plutil", ["-replace", key, "-string", value, path]);
}

export async function macApp(dist: string, out: string, version: string, icon: Buffer) {
  await cp(join(dist, "Electron.app"), out, { recursive: true, verbatimSymlinks: true });
  const contents = join(out, "Contents");
  const resources = join(contents, "Resources");
  await rename(join(contents, "MacOS/Electron"), join(contents, "MacOS", product));
  plist(out, {
    CFBundleName: product,
    CFBundleDisplayName: product,
    CFBundleExecutable: product,
    CFBundleIdentifier: bundle,
    NSMicrophoneUsageDescription: "把你说的话在这台电脑上转成文字。录音不会保存或上传。",
    CFBundleIconFile: `${product}.icns`,
    CFBundleShortVersionString: version,
    CFBundleVersion: version,
  });
  execFileSync("/usr/bin/plutil", [
    "-replace",
    "CFBundleURLTypes",
    "-json",
    JSON.stringify([
      {
        CFBundleURLName: `${bundle}.prompt`,
        CFBundleURLSchemes: ["olivercode"],
        CFBundleTypeRole: "Viewer",
      },
    ]),
    join(contents, "Info.plist"),
  ]);
  execFileSync("/usr/bin/plutil", [
    "-remove",
    "ElectronAsarIntegrity",
    join(contents, "Info.plist"),
  ]);
  for (const kind of ["", "GPU", "Plugin", "Renderer"]) {
    const suffix = ` Helper${kind ? ` (${kind})` : ""}`;
    const from = `Electron${suffix}`;
    const to = product + suffix;
    const helper = join(contents, "Frameworks", `${to}.app`);
    await rename(join(contents, "Frameworks", `${from}.app`), helper);
    await rename(join(helper, "Contents/MacOS", from), join(helper, "Contents/MacOS", to));
    plist(helper, {
      CFBundleName: to,
      CFBundleExecutable: to,
      CFBundleIdentifier: `${bundle}.helper${kind ? `.${kind.toLowerCase()}` : ""}`,
    });
  }
  await rm(join(resources, "electron.icns"));
  await writeFile(join(resources, `${product}.icns`), icon);
  for (const file of ["LICENSE", "LICENSES.chromium.html"])
    await copyFile(join(dist, file), join(resources, file));
  return resources;
}

export function customizeExe(bytes: Buffer, icon: Buffer, version: string) {
  const exe = NtExecutable.from(bytes, { ignoreCert: true });
  const resources = NtExecutableResource.from(exe);
  const icons = Data.IconFile.from(icon).icons.map(({ data }) => data);
  const groups = Resource.IconGroupEntry.fromEntries(resources.entries);
  if (!groups.length) throw new Error("Missing Electron icon group");
  for (const { id, lang } of groups)
    Resource.IconGroupEntry.replaceIconsForResource(resources.entries, id, lang, icons);
  for (const info of Resource.VersionInfo.fromEntries(resources.entries)) {
    info.setFileVersion(version);
    info.setProductVersion(version);
    for (const language of info.getAllLanguagesForStringValues())
      info.setStringValues(language, {
        ProductName: product,
        FileDescription: product,
        InternalName: product,
        OriginalFilename: `${product}.exe`,
      });
    info.outputToResourceEntries(resources.entries);
  }
  resources.outputResource(exe);
  return Buffer.from(exe.generate());
}

export async function windowsApp(dist: string, out: string, version: string, icon: Buffer) {
  const exe = join(dist, "electron.exe");
  await cp(dist, out, { recursive: true, filter: (path) => path !== exe });
  await writeFile(join(out, `${product}.exe`), customizeExe(await readFile(exe), icon, version));
  return join(out, "resources");
}

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Data, NtExecutable, NtExecutableResource, Resource } from "resedit";

const exe = NtExecutable.from(readFileSync(process.argv[2]), { ignoreCert: true });
const { entries } = NtExecutableResource.from(exe);
const groups = Resource.IconGroupEntry.fromEntries(entries);
assert.ok(groups.length);
const original = Data.IconFile.from(readFileSync("release/OliverCode.ico")).icons;
const raw = (icon) => {
  assert.ok(icon.isRaw());
  return Buffer.from(icon.bin);
};
for (const group of groups) {
  const actual = group.getIconItemsFromEntries(entries);
  assert.equal(actual.length, original.length);
  for (const { data } of original) {
    const item = actual.find(
      (value) => (value.width || 256) === data.width && (value.height || 256) === data.height,
    );
    assert.ok(item && raw(data).equals(raw(item)));
  }
  console.log(
    "OC-embedded-icons",
    group.id,
    "match ICO",
    actual.map((item) => item.width || 256).join(","),
  );
}

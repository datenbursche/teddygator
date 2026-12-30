/** The plugin for TeddyCloud: complete, self-contained, and the zip people download is the one in the repository. */
import { expect, test } from "bun:test";
import { join } from "node:path";
const DIR = join(import.meta.dir, "../teddycloud-plugin"), FOLDER = join(DIR, "teddygator");
const files = [...new Bun.Glob("**/*").scanSync({ cwd: FOLDER, onlyFiles: true })].sort();

test("the zip holds exactly the files of the folder", async () => {
  const listed = (await Bun.$`unzip -Z1 ${join(DIR, "teddygator.zip")}`.text()).split("\n").filter((name) => name && !name.endsWith("/")).sort();
  expect(listed).toEqual(files.map((file) => `teddygator/${file}`));
  for (const file of files) {
    const packed = await Bun.$`unzip -p ${join(DIR, "teddygator.zip")} ${`teddygator/${file}`}`.quiet();
    expect(Bun.hash(packed.stdout), `${file}: run teddycloud-plugin/pack.sh`).toBe(Bun.hash(await Bun.file(join(FOLDER, file)).bytes()));
  }
});

test("TeddyCloud finds what it needs, and nothing comes from elsewhere", async () => {
  const about = await Bun.file(join(FOLDER, "plugin.json")).json();
  expect(about).toMatchObject({ pluginName: "TeddyGator", teddyCloudSection: "home" });
  expect(about.version).toMatch(/^\d+\.\d+\.\d+$/);
  const page = await Bun.file(join(FOLDER, "index.html")).text();
  for (const [, used] of page.matchAll(/(?:src="|url\()([^")]+)/g)) expect(files).toContain(used!);
});

test("both languages have the same texts, and the page uses only texts that exist", async () => {
  const script = await Bun.file(join(FOLDER, "script.js")).text(), page = await Bun.file(join(FOLDER, "index.html")).text();
  const [en, de] = ["en", "de"].map((lang) => [...script.match(new RegExp(`\\n    ${lang}: \\{\\n([\\s\\S]*?)\\n    \\},`))![1]!.matchAll(/(\w+): (?:"|\()/g)].map((hit) => hit[1]!).sort());
  expect(en!.length).toBeGreaterThan(9);
  expect(de).toEqual(en!);
  for (const [, key] of page.matchAll(/data-t="(\w+)"/g)) expect(en).toContain(key!);
});

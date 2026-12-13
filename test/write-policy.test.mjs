import test from "node:test";
import assert from "node:assert/strict";
import esbuild from "esbuild";

async function load(entry) {
  const build = await esbuild.build({ entryPoints: [entry], bundle: true, write: false, format: "esm" });
  return import("data:text/javascript;base64," + Buffer.from(build.outputFiles[0].contents).toString("base64"));
}
const { annotationStore } = await load("src/reader/annotation-store.ts");
const { migrateStorageData, bookRecordLimit, pruneBooksLru } = await load("src/storage.ts");
const defaults = { noteWritePolicy: "readonly", syncFrontmatterStatus: false };

test("new installs and existing settings select the intended write policy", () => {
  for (const raw of [null, {}]) {
    assert.equal(migrateStorageData(raw, defaults).data.settings.noteWritePolicy, "readonly");
  }
  assert.equal(migrateStorageData({ schemaVersion: 2, settings: {} }, defaults).data.settings.noteWritePolicy, "inline");
});

for (const policy of ["readonly", "inline", "sidecar"]) {
  test(policy + " book retention", () => {
    const books = Object.fromEntries(Array.from({length: 305}, (_, i) => [i, {lastReadAt: i}]));
    assert.equal(Object.keys(pruneBooksLru(books, bookRecordLimit(policy))).length, policy === "readonly" ? 300 : 305);
  });
}

for (const policy of ["readonly", "sidecar"]) {
  test(policy + " annotation CRUD never writes the original", async () => {
    const path = "Books/One.md";
    const sidecar = "Books/One.annotations.md";
    const files = new Map([[path, "Original"]]);
    let originalWrites = 0;
    function check(target) {
      if (target === path) { originalWrites++; assert.fail("Original note write"); }
      assert.equal(policy, "sidecar");
      assert.equal(target, sidecar);
    }
    const vault = {
      getFileByPath: key => files.has(key) ? {path: key} : null,
      read: file => files.get(file.path),
      create(key, content) { check(key); files.set(key, content); },
      modify(file, content) { check(file.path); files.set(file.path, content); },
      process(file, update) { check(file.path); files.set(file.path, update(files.get(file.path))); },
    };
    const book = {};
    const open = () => annotationStore(policy, path, vault, book, async () => {}, {});
    const record = { id: "1", kind: "note", color: "blue", anchor: {v: 1, quote: "One", prefix: "", hint: 0},
      filePath: path, createdAt: 1, updatedAt: 2, noteText: "First\n## Second" };
    await open().update(records => [...records, record]);
    assert.deepEqual(await open().list(), [record]);
    if (policy === "sidecar") { assert.match(files.get(sidecar), /> First\n> ## Second/); }
    await open().update(records => records.map(item => ({...item, noteText: "Changed"})));
    assert.deepEqual(await open().list(), [{...record, noteText: "Changed"}]);
    await open().update(records => records.filter(item => item.id !== record.id));
    assert.deepEqual(await open().list(), []);
    assert.equal(originalWrites, 0);
  });
}

test("policy backup preserves the exact data file", async () => {
  const { backupPluginData } = await load("src/reader/policy-migration.ts");
  const writes = [];
  const raw = '{ "books": {} }\n';
  await backupPluginData({ write: (...args) => writes.push(args) }, "plugins/wf", raw, 123);
  assert.deepEqual(writes, [["plugins/wf/data.backup-123.json", raw]]);
});

test("migrating a marked note through both detached policies preserves its single inline footnote", async () => {
  const { migrateNotePolicyData } = await load("src/reader/policy-migration.ts");
  const file = { path: "One.md" };
  let raw = "==One==[^r-1]\n\n[^r-1]: First";
  const original = raw;
  const data = { readonly: [], sidecar: [] };
  const plugin = {
    settings: {},
    app: { vault: { cachedRead: () => raw, process: (_, update) => { raw = update(raw); } } },
    detachedStore: (_, policy) => ({
      list: () => data[policy],
      update: change => { data[policy] = change(data[policy]); },
    }),
  };
  for (const policy of ["readonly", "sidecar", "inline"]) {
    plugin.settings.noteWritePolicy = policy;
    assert.equal(await migrateNotePolicyData(plugin, [file]), 1);
    assert.equal(raw, original);
  }
  assert.deepEqual(data, { readonly: [], sidecar: [] });
});

import type { DataAdapter, TFile } from "obsidian";
import type WaitforitCompanionPlugin from "../main";
import type { DetachedAnnotationRecord } from "../storage";
import { addFootnoteAnnotation, applyHighlight, applyUnderline, extractAnnotationsIndex, updateFootnoteAnnotation, type AnnotationRecord, matchSelectionInSource } from "./annotations";

export async function backupPluginData(adapter: Pick<DataAdapter, "write">, manifestDir: string, rawJson: string, timestamp: number) {
  const path = manifestDir + "/data.backup-" + timestamp + ".json";
  await adapter.write(path, rawJson);
  return path;
}

function sourceId(record: AnnotationRecord): string {
  return "inline-" + JSON.stringify([record.kind, record.quote, record.anchor.prefix, record.footnoteLabel, record.rawStart]);
}

function writeInline(raw: string, rec: DetachedAnnotationRecord): string {
  const existing = extractAnnotationsIndex(raw).find(item => sourceId(item) === rec.id ||
    (item.kind === rec.kind && item.quote === rec.anchor.quote && item.anchor.prefix === rec.anchor.prefix && item.hint === rec.anchor.hint));
  if (existing && existing.color === (rec.color ?? null)) {
    if (existing.noteText === (rec.noteText ?? null)) { return raw; }
    if (existing.footnoteLabel && rec.noteText) { return updateFootnoteAnnotation(raw, existing.footnoteLabel, rec.noteText); }
  }
  const match = matchSelectionInSource(raw, { selected: rec.anchor.quote, prefix: rec.anchor.prefix, suffix: "", hint: rec.anchor.hint });
  if (!match.ok) { throw new Error("Annotation anchor missing: " + rec.filePath); }
  let next = raw;
  if (rec.kind === "highlight") { next = applyHighlight(raw, match, rec.color ?? "plain"); }
  if (rec.kind === "underline") { next = applyUnderline(raw, match); }
  if (rec.noteText) {
    const updated = matchSelectionInSource(next, { selected: rec.anchor.quote, prefix: rec.anchor.prefix, suffix: "", hint: rec.anchor.hint });
    if (!updated.ok) { throw new Error("Annotation anchor missing: " + rec.filePath); }
    next = addFootnoteAnnotation(next, updated, rec.noteText).content;
  }
  return next;
}

export async function migrateNotePolicyData(plugin: WaitforitCompanionPlugin, files: TFile[]): Promise<number> {
  const policy = plugin.settings.noteWritePolicy;
  let count = 0;
  for (const file of files) {
    if (file.path.endsWith(".annotations.md")) { continue; }
    const sourcePolicies = (["readonly", "sidecar"] as const).filter(source => source !== policy);
    for (const source of sourcePolicies) {
      const backend = plugin.detachedStore(file.path, source);
      const records = await backend.list();
      if (!records.length) { continue; }
      if (policy === "inline") {
        await plugin.app.vault.process(file, raw => records.reduce(writeInline, raw));
      } else {
        await plugin.detachedStore(file.path, policy).update(items => [...items, ...records.filter(r => !items.some(i => i.id === r.id))]);
      }
      const ids = new Set(records.map(r => r.id));
      await backend.update(items => items.filter(r => !ids.has(r.id)));
      count += records.length;
    }
    if (policy !== "inline") {
      // Import source marks without modifying the protected Markdown file.
      const indexed = extractAnnotationsIndex(await plugin.app.vault.cachedRead(file), { filePath: file.path });
      if (!indexed.length) { continue; }
      await plugin.detachedStore(file.path, policy).update(items => {
        const added = indexed.filter(r => !items.some(i => i.id === sourceId(r))).map(r => ({
          id: sourceId(r), kind: r.kind, anchor: { ...r.anchor, quote: r.quote || r.anchor.quote },
          filePath: file.path, color: r.color ?? undefined, noteText: r.noteText ?? undefined,
          createdAt: Date.now(), updatedAt: Date.now(),
        })).filter(r => r.anchor.quote);
        count += added.length;
        return [...items, ...added];
      });
    }
  }
  return count;
}

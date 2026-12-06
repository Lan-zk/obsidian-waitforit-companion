import { Modal, normalizePath, Notice, TFile, type App } from "obsidian";
import { t } from "../i18n";
import {
  appendDigestDocument,
  appendSelectionExcerptDocument,
  buildAnnotationsDigestDocument,
  buildBookDigestDocument,
  classifyDigestConflict,
  nextAvailableCopyPath,
  resolveDigestTargetPath,
  type DigestConflictMode,
} from "./digest-core";
import type { AnnotationDigestMeta } from "./annotations";

type ConflictResolution = "overwrite" | "append" | "copy" | "cancel";

async function ensureParentFolder(app: App, filePath: string): Promise<void> {
  const normalized = normalizePath(filePath);
  const parts = normalized.split("/");
  parts.pop();
  let cur = "";
  for (const part of parts) {
    cur = cur ? `${cur}/${part}` : part;
    if (!app.vault.getAbstractFileByPath(cur)) {
      await app.vault.createFolder(cur);
    }
  }
}

class DigestConflictModal extends Modal {
  private decided: ConflictResolution = "cancel";

  constructor(
    app: App,
    private readonly targetPath: string,
    private readonly copyPath: string,
    private readonly mode: Exclude<DigestConflictMode, "create">,
    private readonly resolvePromise: (choice: ConflictResolution) => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl, modalEl } = this;
    modalEl.classList.add("wf-digest-modal");
    contentEl.empty();

    contentEl.createEl("h3", {
      text: this.mode === "foreign-conflict"
        ? t("anno.digestForeignTitle")
        : t("anno.digestConflictTitle"),
    });
    contentEl.createEl("p", {
      text: this.mode === "foreign-conflict"
        ? t("anno.digestForeignDesc", { path: this.targetPath, copyPath: this.copyPath })
        : t("anno.digestConflictDesc", { path: this.targetPath }),
    });

    const actions = contentEl.createDiv({ cls: "wf-digest-modal-actions" });

    if (this.mode === "waitforit-existing") {
      const overwriteBtn = actions.createEl("button", {
        cls: "mod-warning",
        text: t("anno.digestOverwrite"),
        attr: { type: "button" },
      });
      overwriteBtn.addEventListener("click", () => {
        this.decided = "overwrite";
        this.close();
      });

      const appendBtn = actions.createEl("button", {
        cls: "mod-cta",
        text: t("anno.digestAppend"),
        attr: { type: "button" },
      });
      appendBtn.addEventListener("click", () => {
        this.decided = "append";
        this.close();
      });
    }

    const copyBtn = actions.createEl("button", {
      cls: this.mode === "foreign-conflict" ? "mod-cta" : "",
      text: t("anno.digestSaveCopy"),
      attr: { type: "button" },
    });
    copyBtn.addEventListener("click", () => {
      this.decided = "copy";
      this.close();
    });

    const cancelBtn = actions.createEl("button", {
      text: t("anno.noteCancel"),
      attr: { type: "button" },
    });
    cancelBtn.addEventListener("click", () => {
      this.decided = "cancel";
      this.close();
    });
  }

  onClose(): void {
    this.contentEl.empty();
    this.resolvePromise(this.decided);
  }
}

function promptConflictResolution(
  app: App,
  targetPath: string,
  copyPath: string,
  mode: Exclude<DigestConflictMode, "create">
): Promise<ConflictResolution> {
  return new Promise((resolve) => {
    const modal = new DigestConflictModal(app, targetPath, copyPath, mode, resolve);
    modal.open();
  });
}

function digestMeta(title: string, sourceLink: string): AnnotationDigestMeta {
  return {
    title,
    sourceLink,
    colorNames: {
      plain: t("anno.color.plain"),
      red: t("anno.color.red"),
      orange: t("anno.color.orange"),
      yellow: t("anno.color.yellow"),
      green: t("anno.color.green"),
      blue: t("anno.color.blue"),
      purple: t("anno.color.purple"),
    },
    noteLabel: t("anno.modeNote"),
    underlineLabel: t("anno.modeUnderline"),
    untitledSection: t("reader.tocUntitled"),
  };
}

/** Writes `markdown` as `<digestFolder>/<stem> - Digest.md`, never silently overwriting foreign notes. */
async function persistDigest(
  app: App,
  stem: string,
  markdown: string,
  digestFolder: string
): Promise<TFile | null> {
  const targetPath = normalizePath(resolveDigestTargetPath(digestFolder, stem));
  const existing = app.vault.getAbstractFileByPath(targetPath);

  if (!(existing instanceof TFile)) {
    const safePath = existing
      ? normalizePath(nextAvailableCopyPath(targetPath, (p) => app.vault.getAbstractFileByPath(p) !== null))
      : targetPath;
    await ensureParentFolder(app, safePath);
    const created = await app.vault.create(safePath, markdown);
    new Notice(t("anno.digestSavedNotice", { path: created.path }));
    return created;
  }

  const existingRaw = await app.vault.read(existing);
  const mode = classifyDigestConflict(existingRaw);
  const copyPath = normalizePath(
    nextAvailableCopyPath(targetPath, (p) => app.vault.getAbstractFileByPath(p) !== null)
  );

  const choice = mode === "create"
    ? "overwrite"
    : await promptConflictResolution(app, targetPath, copyPath, mode);

  if (choice === "cancel") return null;

  if (choice === "overwrite" && mode === "waitforit-existing") {
    await app.vault.modify(existing, markdown);
    new Notice(t("anno.digestSavedNotice", { path: existing.path }));
    return existing;
  }

  if (choice === "append" && mode === "waitforit-existing") {
    const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
    const next = appendDigestDocument(existingRaw, markdown, stamp);
    await app.vault.modify(existing, next);
    new Notice(t("anno.digestSavedNotice", { path: existing.path }));
    return existing;
  }

  await ensureParentFolder(app, copyPath);
  const created = await app.vault.create(copyPath, markdown);
  new Notice(t("anno.digestSavedNotice", { path: created.path }));
  return created;
}

/** Exports all highlights, underlines, and `[^r-N]` notes in `file` as a standard Markdown digest note. */
export async function exportAnnotationsDigest(
  app: App,
  file: TFile,
  digestFolder: string
): Promise<TFile | null> {
  const rawSource = await app.vault.cachedRead(file);
  const digestTitle = `${file.basename} — ${t("anno.digestTitleSuffix")}`;
  const { markdown, count } = buildAnnotationsDigestDocument(
    rawSource,
    { ...digestMeta(digestTitle, file.path.replace(/\.md$/i, "")), filePath: file.path }
  );

  if (count === 0) {
    new Notice(t("anno.digestEmptyNotice"));
    return null;
  }

  return persistDigest(app, file.basename, markdown, digestFolder);
}

/** Exports every note of a virtual book as one combined Markdown digest note. */
export async function exportBookDigest(
  app: App,
  book: { title: string; files: readonly TFile[] },
  digestFolder: string
): Promise<TFile | null> {
  const sources: Array<{ path: string; raw: string }> = [];
  for (const file of book.files) {
    sources.push({ path: file.path, raw: await app.vault.cachedRead(file) });
  }
  const digestTitle = `${book.title} — ${t("anno.digestTitleSuffix")}`;
  const { markdown, count } = buildBookDigestDocument(sources, digestMeta(digestTitle, book.title));

  if (count === 0) {
    new Notice(t("anno.digestEmptyNotice"));
    return null;
  }

  return persistDigest(app, book.title, markdown, digestFolder);
}

/** Saves an arbitrary selected passage as a cited blockquote excerpt into the source book's digest note. */
export async function saveSelectionAsExcerpt(
  app: App,
  file: TFile,
  digestFolder: string,
  selectedText: string,
  heading?: string | null
): Promise<TFile | null> {
  const clean = selectedText.trim();
  if (!clean) return null;

  const digestTitle = `${file.basename} — ${t("anno.digestTitleSuffix")}`;
  const targetPath = normalizePath(resolveDigestTargetPath(digestFolder, file.basename));
  const existing = app.vault.getAbstractFileByPath(targetPath);

  if (!(existing instanceof TFile)) {
    const safePath = existing
      ? normalizePath(nextAvailableCopyPath(targetPath, (p) => app.vault.getAbstractFileByPath(p) !== null))
      : targetPath;
    await ensureParentFolder(app, safePath);
    const content = appendSelectionExcerptDocument(null, {
      excerpt: clean,
      title: digestTitle,
      sourcePath: file.path,
      heading,
      excerptSectionLabel: t("anno.digestExcerptsHeading"),
    });
    const created = await app.vault.create(safePath, content);
    new Notice(t("anno.excerptSavedNotice", { path: created.path }));
    return created;
  }

  const existingRaw = await app.vault.read(existing);
  const mode = classifyDigestConflict(existingRaw);
  if (mode === "foreign-conflict") {
    const copyPath = normalizePath(
      nextAvailableCopyPath(targetPath, (p) => app.vault.getAbstractFileByPath(p) !== null)
    );
    const dotIdx = targetPath.lastIndexOf(".");
    const stemPart = dotIdx >= 0 ? targetPath.slice(0, dotIdx) : targetPath;
    const extPart = dotIdx >= 0 ? targetPath.slice(dotIdx) : "";
    for (let n = 2; n <= 50; n++) {
      const candidate = normalizePath(`${stemPart} (${n})${extPart}`);
      const candidateFile = app.vault.getAbstractFileByPath(candidate);
      if (!(candidateFile instanceof TFile)) break;
      const candRaw = await app.vault.read(candidateFile);
      if (classifyDigestConflict(candRaw) === "waitforit-existing") {
        const next = appendSelectionExcerptDocument(candRaw, {
          excerpt: clean,
          title: digestTitle,
          sourcePath: file.path,
          heading,
          excerptSectionLabel: t("anno.digestExcerptsHeading"),
        });
        await app.vault.modify(candidateFile, next);
        new Notice(t("anno.excerptSavedNotice", { path: candidateFile.path }));
        return candidateFile;
      }
    }
    await ensureParentFolder(app, copyPath);
    const content = appendSelectionExcerptDocument(null, {
      excerpt: clean,
      title: digestTitle,
      sourcePath: file.path,
      heading,
      excerptSectionLabel: t("anno.digestExcerptsHeading"),
    });
    const created = await app.vault.create(copyPath, content);
    new Notice(t("anno.excerptSavedNotice", { path: created.path }));
    return created;
  }

  const next = appendSelectionExcerptDocument(existingRaw, {
    excerpt: clean,
    title: digestTitle,
    sourcePath: file.path,
    heading,
    excerptSectionLabel: t("anno.digestExcerptsHeading"),
  });
  await app.vault.modify(existing, next);
  new Notice(t("anno.excerptSavedNotice", { path: existing.path }));
  return existing;
}

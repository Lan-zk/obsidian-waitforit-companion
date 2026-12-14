import type { TAbstractFile, TFile, Vault } from "obsidian";
import { convertEpub } from "./epub";
import { convertFb2 } from "./fb2";
import { bookMarkdown } from "./markdown";
import {
  cleanBookTitle,
  ensureFolder,
  findExistingImportedBook,
  uniqueBookPaths,
  type ImportOrganization,
} from "./paths";
import { convertText } from "./text";

export function isBookExtension(ext: string): ext is "epub" | "txt" | "fb2" {
  return ext === "epub" || ext === "txt" || ext === "fb2";
}

export type DuplicateImportChoice = "open" | "copy" | "cancel";

export type ImportIntoVaultResult =
  | { status: "imported"; file: TFile; title: string }
  | { status: "existing"; file: TFile; title: string }
  | { status: "cancelled"; existingPath: string; title: string };

export async function importIntoVault(
  vault: Vault,
  folder: string,
  name: string,
  buffer: ArrayBuffer,
  options?: {
    organization?: ImportOrganization;
    onDuplicate?: (existingPath: string, title: string) => Promise<DuplicateImportChoice>;
  }
): Promise<ImportIntoVaultResult> {
  const dot = name.lastIndexOf(".");
  const ext = dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
  if (!isBookExtension(ext) || buffer.byteLength > 128 * 1024 * 1024) {
    throw new Error("Unsupported book format or file size");
  }
  const fallbackTitle = cleanBookTitle(name.slice(0, dot));
  const placeholderAssets = "__WF_ASSETS__";
  const book = ext === "epub" ? await convertEpub(buffer, fallbackTitle, placeholderAssets) :
    ext === "fb2" ? convertFb2(new Uint8Array(buffer), fallbackTitle, placeholderAssets) :
      convertText(new Uint8Array(buffer), fallbackTitle);

  const list = async (path: string) => {
    const { files, folders } = await vault.adapter.list(path || "/");
    return [
      ...files.map((file) => ({ path: file, folder: false })),
      ...folders.map((folder) => ({ path: folder, folder: true })),
    ];
  };
  const organization: ImportOrganization = options?.organization ?? "book-folder";
  const destination = await ensureFolder(folder, list, (path) => vault.createFolder(path));
  const bookTitle = book.title || fallbackTitle;
  if (options?.onDuplicate) {
    const existingPath = await findExistingImportedBook(
      destination,
      bookTitle,
      book.author ?? "",
      organization,
      list
    );
    if (existingPath) {
      const choice = await options.onDuplicate(existingPath, bookTitle);
      if (choice === "cancel") {
        return { status: "cancelled", existingPath, title: bookTitle };
      }
      if (choice === "open") {
        const existingFile = vault.getAbstractFileByPath(existingPath);
        if (existingFile && "extension" in existingFile) {
          return { status: "existing", file: existingFile as TFile, title: bookTitle };
        }
        return { status: "cancelled", existingPath, title: bookTitle };
      }
    }
  }
  const created: TAbstractFile[] = [];
  const paths = await uniqueBookPaths(
    destination,
    bookTitle,
    book.author ?? "",
    organization,
    list,
    async (path) => {
      const createdDir = await vault.createFolder(path);
      created.push(createdDir);
      return createdDir;
    },
  );

  const relAssets = paths.noteFolder && paths.assets.startsWith(paths.noteFolder + "/")
    ? paths.assets.slice(paths.noteFolder.length + 1)
    : paths.assets.split("/").at(-1) ?? "assets";
  const encodedRelAssets = relAssets
    .split("/")
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg).replace(/[()]/g, (c) => (c === "(" ? "%28" : "%29")))
    .join("/");
  const rewrittenBook = {
    ...book,
    blocks: book.blocks.map((block) => block.split(`./${placeholderAssets}/`).join(`./${encodedRelAssets}/`)),
  };

  try {
    if (rewrittenBook.assets.size) {
      created.push(await vault.createFolder(paths.assets));
      for (const [assetName, data] of rewrittenBook.assets) {
        const bytes = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
        created.push(await vault.createBinary(paths.assets + "/" + assetName, bytes));
      }
    }
    const file = await vault.create(paths.note, bookMarkdown(rewrittenBook, paths.assets));
    return { status: "imported", file, title: rewrittenBook.title };
  } catch (error) {
    // Remove only this import's files, leaving a directory if another writer used it.
    for (const file of created.reverse()) {
      if (file.path === paths.assets || file.path === paths.noteFolder) {
        const children = await list(file.path).catch(() => null);
        if (!children || children.length) {
          continue;
        }
      }
      await vault.delete(file, false).catch(() => {});
    }
    throw error;
  }
}

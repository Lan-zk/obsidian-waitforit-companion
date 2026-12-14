interface Slot {
  path: string;
  folder: boolean;
}

type ListFolder = (folder: string) => Promise<Slot[]>;

function pathKey(path: string): string {
  return path.normalize("NFC").toLowerCase();
}

function join(folder: string, name: string): string {
  return folder ? folder + "/" + name : name;
}

const RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const UNSAFE_CHARACTERS = /[<>:"/\\|?*\u0000-\u001f]/;

export function safeStem(value: string): string {
  // Leave space for the collision suffix and extension under filesystem name limits.
  const clean = Array.from(value.normalize("NFC").replace(/[<>:"/\\|?*\u0000-\u001f#^\[\]]/g, "-"))
    .slice(0, 60).join("").trim().replace(/^\.+|[. ]+$/g, "") || "Book";
  return RESERVED_NAME.test(clean) ? "_" + clean : clean;
}

export async function ensureFolder(path: string, list: ListFolder, create: (path: string) => Promise<unknown>): Promise<string> {
  const parts = path.trim().replace(/\\/g, "/").replace(/\/+$/, "").split("/").filter(Boolean);
  if (parts.some((part) => part.startsWith(".") || /[. ]$/.test(part) ||
    UNSAFE_CHARACTERS.test(part) || RESERVED_NAME.test(part))) {
    throw new Error("Invalid bookshelf folder path");
  }
  let folder = "";
  for (const part of parts) {
    const next = join(folder, part);
    const existing = (await list(folder)).find((entry) => pathKey(entry.path) === pathKey(next));
    if (existing) {
      if (!existing.folder) {
        throw new Error("A file occupies the bookshelf folder path");
      }
      folder = existing.path;
    } else {
      await create(next);
      folder = next;
    }
  }
  return folder;
}

export type ImportOrganization = "book-folder" | "author-folder" | "flat";

export async function findExistingImportedBook(
  rootFolder: string,
  title: string,
  author: string,
  organization: ImportOrganization,
  list: ListFolder
): Promise<string | null> {
  const stem = safeStem(cleanBookTitle(title));
  if (organization === "flat") {
    const target = join(rootFolder, `${stem}.md`);
    const match = (await list(rootFolder)).find((e) => !e.folder && pathKey(e.path) === pathKey(target));
    return match ? match.path : null;
  }

  let parentFolder = rootFolder;
  if (organization === "author-folder" && author.trim()) {
    const targetAuthorFolder = join(rootFolder, safeStem(author.trim()));
    const authorEntry = (await list(rootFolder)).find(
      (e) => e.folder && pathKey(e.path) === pathKey(targetAuthorFolder)
    );
    if (!authorEntry) return null;
    parentFolder = authorEntry.path;
  }

  const targetBookFolder = join(parentFolder, stem);
  const folderEntry = (await list(parentFolder)).find(
    (e) => e.folder && pathKey(e.path) === pathKey(targetBookFolder)
  );
  if (!folderEntry) return null;
  const children = await list(folderEntry.path);
  const expectedNote = join(folderEntry.path, `${stem}.md`);
  const exactNote = children.find((e) => !e.folder && pathKey(e.path) === pathKey(expectedNote));
  if (exactNote) return exactNote.path;
  const anyMd = children.find((e) => !e.folder && e.path.toLowerCase().endsWith(".md"));
  return anyMd ? anyMd.path : null;
}

export function cleanBookTitle(raw: string): string {
  const cleaned = raw
    .replace(/\s*\([^)]*(?:z-library|zlibrary|1lib|anna['’]?s archive|libgen|zlib)[^)]*\)/gi, "")
    .replace(/\s*\[[^\]]*(?:z-library|zlibrary|1lib|anna['’]?s archive|libgen|zlib)[^\]]*\]/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || raw.trim() || "Book";
}

export async function uniquePath(folder: string, base: string, list: ListFolder): Promise<{ note: string; assets: string }> {
  const occupied = new Set((await list(folder)).map((entry) => pathKey(entry.path)));
  const stem = safeStem(base);
  for (let i = 1; ; i++) {
    const candidate = join(folder, i === 1 ? stem : `${stem} (${i})`);
    const note = candidate + ".md";
    const assets = candidate + ".assets";
    if (!occupied.has(pathKey(note)) && !occupied.has(pathKey(assets))) {
      return { note, assets };
    }
  }
}

export async function uniqueBookPaths(
  rootFolder: string,
  title: string,
  author: string,
  organization: ImportOrganization,
  list: ListFolder,
  create: (path: string) => Promise<unknown>,
): Promise<{ noteFolder: string; note: string; assets: string; createdParentFolder: boolean }> {
  const cleanTitle = cleanBookTitle(title);
  if (organization === "flat") {
    const flat = await uniquePath(rootFolder, cleanTitle, list);
    return {
      noteFolder: rootFolder,
      note: flat.note,
      assets: flat.assets,
      createdParentFolder: false,
    };
  }

  let parentFolder = rootFolder;
  if (organization === "author-folder" && author.trim()) {
    const authorStem = safeStem(author.trim());
    const targetAuthorFolder = join(rootFolder, authorStem);
    const existing = (await list(rootFolder)).find((entry) => pathKey(entry.path) === pathKey(targetAuthorFolder));
    if (existing) {
      if (existing.folder) {
        parentFolder = existing.path;
      }
    } else {
      await create(targetAuthorFolder);
      parentFolder = targetAuthorFolder;
    }
  }

  const occupied = new Set((await list(parentFolder)).map((entry) => pathKey(entry.path)));
  const stem = safeStem(cleanTitle);
  for (let i = 1; ; i++) {
    const folderName = i === 1 ? stem : `${stem} (${i})`;
    const bookFolder = join(parentFolder, folderName);
    if (!occupied.has(pathKey(bookFolder))) {
      await create(bookFolder);
      return {
        noteFolder: bookFolder,
        note: join(bookFolder, `${stem}.md`),
        assets: join(bookFolder, "assets"),
        createdParentFolder: true,
      };
    }
  }
}

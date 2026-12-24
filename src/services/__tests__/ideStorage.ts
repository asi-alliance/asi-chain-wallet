import IDEStorageService, { IDEFile, IDEItem } from "../ideStorage";

const FILES_KEY = "asi_wallet_ide_files";
const VERSION_KEY = "asi_wallet_ide_files_version";

const storage = new Map<string, string>();
const getItem = localStorage.getItem as jest.Mock;
const setItem = localStorage.setItem as jest.Mock;

const fileItems = (items: IDEItem[]): IDEFile[] =>
  items.filter((item): item is IDEFile => item.type === "file");

const exampleNames = (items: IDEItem[]): string[] =>
  fileItems(items)
    .filter((item) => item.folderId === "examples-folder")
    .map((item) => item.name);

beforeEach(() => {
  storage.clear();
  getItem.mockImplementation((key: string) => storage.get(key) ?? null);
  setItem.mockImplementation((key: string, value: string) => {
    storage.set(key, value);
  });
});

const userFile: IDEFile = {
  id: "user-file-1",
  name: "my-contract.rho",
  content: "new x in { x!(1) }",
  type: "file",
  modified: true,
  createdAt: new Date("2026-11-01T10:00:00.000Z"),
  updatedAt: new Date("2026-11-01T10:00:00.000Z"),
};

describe("IDEStorageService examples", () => {
  it("seeds every bundled example on a first visit", () => {
    const items = IDEStorageService.loadFiles();

    expect(exampleNames(items)).toEqual([
      "hello.rho",
      "counter.rho",
      "collections.rho",
      "hash.rho",
      "token-metadata.rho",
      "registry.rho",
    ]);
    expect(storage.get(VERSION_KEY)).toBe("1.4");
  });

  it("updates only the original hello example without restoring deleted files", () => {
    const original = {
      ...userFile,
      id: "hello-rho",
      name: "hello.rho",
      folderId: "examples-folder",
      modified: false,
      content: `new stdout(\`rho:io:stdout\`), deployerId(\`rho:rchain:deployerId\`) in {
  stdout!("Hello from ASI Wallet!") |
  deployerId!("Deploy successful")
}`,
    };
    const copy = { ...original, id: "user-copy" };
    storage.set(FILES_KEY, JSON.stringify([original, copy]));
    storage.set(VERSION_KEY, "1.3");

    const items = IDEStorageService.loadFiles();
    expect(items).toEqual([
      { ...original, content: 'new stdout(`rho:io:stdout`) in {\n  stdout!("Hello from ASI Wallet!")\n}' },
      copy,
    ]);
    expect(IDEStorageService.loadFiles()).toEqual(items);
  });

  it("keeps user files and adds the new examples on a version change", () => {
    storage.set(FILES_KEY, JSON.stringify([userFile]));
    storage.set(VERSION_KEY, "1.2");

    const items = IDEStorageService.loadFiles();

    expect(
      fileItems(items).find((item) => item.id === "user-file-1")?.content,
    ).toBe("new x in { x!(1) }");
    expect(exampleNames(items)).toContain("counter.rho");
    expect(storage.get(VERSION_KEY)).toBe("1.4");
  });

  it.each(["1.2", undefined])("retries a failed migration from version %s", (version) => {
    const savedFiles = JSON.stringify([userFile]);
    storage.set(FILES_KEY, savedFiles);
    if (version) {
      storage.set(VERSION_KEY, version);
    }
    setItem.mockImplementationOnce(() => {
      throw new Error("QuotaExceededError");
    });
    const logError = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(IDEStorageService.loadFiles()).toEqual([userFile]);
      expect(storage.get(FILES_KEY)).toBe(savedFiles);
      expect(storage.get(VERSION_KEY)).toBe(version);
      expect(IDEStorageService.loadFiles()).toContainEqual(userFile);
      expect(storage.get(VERSION_KEY)).toBe("1.4");
    } finally {
      logError.mockRestore();
    }
  });

  it("keeps a same-named user file in a custom Examples folder", () => {
    const folder = {
      id: "user-examples",
      name: "Examples",
      type: "folder",
      createdAt: userFile.createdAt,
      updatedAt: userFile.updatedAt,
    };
    const counter = { ...userFile, name: "counter.rho", folderId: folder.id };
    storage.set(FILES_KEY, JSON.stringify([folder, counter]));
    storage.set(VERSION_KEY, "1.2");

    const items = IDEStorageService.loadFiles();
    expect(items.filter((item) => item.name === "Examples")).toEqual([folder]);
    expect(fileItems(items).filter((item) => item.name === "counter.rho")).toEqual([counter]);
    expect(fileItems(items).find((item) => item.name === "hash.rho")?.folderId).toBe(folder.id);
  });

  it.each([undefined, "1.3", "1.4"])("imports a backup with examples version %s", async (examplesVersion) => {
    storage.set(VERSION_KEY, "1.4");
    const backup = { version: "1.0", examplesVersion, files: [userFile], folders: [] };
    const imported = await IDEStorageService.importWorkspace(
      new File([JSON.stringify(backup)], "workspace.json"),
    );

    expect(imported).toContainEqual(userFile);
    expect(exampleNames(imported)).toHaveLength(examplesVersion ? 0 : 6);
  });

  it.each([true, false])("preserves edited examples with modified=%s", (modified) => {
    const editedHello: IDEFile = {
      id: "hello-rho",
      name: "hello.rho",
      content: "// my version",
      folderId: "examples-folder",
      type: "file",
      modified,
      createdAt: new Date("2026-11-01T10:00:00.000Z"),
      updatedAt: new Date("2026-11-01T10:00:00.000Z"),
    };
    storage.set(FILES_KEY, JSON.stringify([editedHello]));
    storage.set(VERSION_KEY, "1.2");

    const items = IDEStorageService.loadFiles();

    expect(
      fileItems(items).find((item) => item.id === "hello-rho")?.content,
    ).toBe("// my version");
  });

  it("does not duplicate examples on a repeated load", () => {
    const first = fileItems(IDEStorageService.loadFiles());
    const second = fileItems(IDEStorageService.loadFiles());

    expect(second).toHaveLength(first.length);
    expect(new Set(second.map((item) => item.id)).size).toBe(second.length);
  });
});

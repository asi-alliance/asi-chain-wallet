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
    expect(storage.get(VERSION_KEY)).toBe("1.3");
  });

  it("keeps user files and adds the new examples on a version change", () => {
    const userFile: IDEFile = {
      id: "user-file-1",
      name: "my-contract.rho",
      content: "new x in { x!(1) }",
      type: "file",
      modified: true,
      createdAt: new Date("2026-11-01T10:00:00.000Z"),
      updatedAt: new Date("2026-11-01T10:00:00.000Z"),
    };
    storage.set(FILES_KEY, JSON.stringify([userFile]));
    storage.set(VERSION_KEY, "1.2");

    const items = IDEStorageService.loadFiles();

    expect(
      fileItems(items).find((item) => item.id === "user-file-1")?.content,
    ).toBe("new x in { x!(1) }");
    expect(exampleNames(items)).toContain("counter.rho");
    expect(storage.get(VERSION_KEY)).toBe("1.3");
  });

  it("does not overwrite an edited example", () => {
    const editedHello: IDEFile = {
      id: "hello-rho",
      name: "hello.rho",
      content: "// my version",
      folderId: "examples-folder",
      type: "file",
      modified: true,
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

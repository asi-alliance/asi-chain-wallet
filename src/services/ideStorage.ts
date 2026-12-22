// IDE Storage Service for managing Rholang files and folders

import { HELLO_CONTRACT } from "constants/helloContract";

export interface IDEFile {
  id: string;
  name: string;
  content: string;
  folderId?: string;
  type: 'file';
  modified: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface IDEFolder {
  id: string;
  name: string;
  parentId?: string;
  type: 'folder';
  createdAt: Date;
  updatedAt: Date;
}

export type IDEItem = IDEFile | IDEFolder;

const EXAMPLES_FOLDER_ID = 'examples-folder';
const CONTRACTS_FOLDER_ID = 'contracts-folder';

const LEGACY_HELLO_CONTRACT = `new stdout(\`rho:io:stdout\`), deployerId(\`rho:rchain:deployerId\`) in {
  stdout!("Hello from ASI Wallet!") |
  deployerId!("Deploy successful")
}`;

class IDEStorageService {
  private static readonly STORAGE_KEY = 'asi_wallet_ide_files';
  private static readonly WORKSPACE_KEY = 'asi_wallet_ide_workspace';
  private static readonly EXAMPLES_VERSION_KEY = 'asi_wallet_ide_files_version';
  private static readonly EXAMPLES_VERSION = '1.4'; // Increment when examples change

  static saveFiles(files: IDEItem[]): boolean {
    try {
      const serialized = JSON.stringify(files, (key, value) => {
        if (value instanceof Date) {
          return value.toISOString();
        }
        return value;
      });
      localStorage.setItem(this.STORAGE_KEY, serialized);
      return true;
    } catch (error) {
      console.error('Error saving IDE files:', error);
      return false;
    }
  }

  private static saveMigratedFiles(files: IDEItem[]): boolean {
    if (!this.saveFiles(files)) {
      return false;
    }

    try {
      localStorage.setItem(this.EXAMPLES_VERSION_KEY, this.EXAMPLES_VERSION);
    } catch (error) {
      console.error('Error saving IDE examples version:', error);
    }
    return true;
  }

  static loadFiles(): IDEItem[] {
    try {
      const stored = localStorage.getItem(this.STORAGE_KEY);
      const versionStored = localStorage.getItem(this.EXAMPLES_VERSION_KEY);

      if (!stored) {
        const defaultFiles = this.getDefaultFiles();
        this.saveMigratedFiles(defaultFiles);
        return defaultFiles;
      }

      const parsed: IDEItem[] = JSON.parse(stored, (key, value) => {
        if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)) {
          return new Date(value);
        }
        return value;
      });

      if (versionStored === this.EXAMPLES_VERSION) {
        return parsed;
      }

      const merged = this.migrateExamples(parsed, versionStored);
      return this.saveMigratedFiles(merged) ? merged : parsed;
    } catch (error) {
      console.error('Error loading IDE files:', error);
      return this.getDefaultFiles();
    }
  }

  private static migrateExamples(items: IDEItem[], version?: string | null): IDEItem[] {
    const updated = items.map((item) =>
      item.type === 'file' && item.id === 'hello-rho' && item.name === 'hello.rho'
        && !item.modified && item.content === LEGACY_HELLO_CONTRACT
        ? { ...item, content: HELLO_CONTRACT }
        : item,
    );

    // Version 1.3 already had the full set. Respect any examples the user deleted.
    return version === '1.3' ? updated : this.addMissingDefaultItems(updated);
  }

  private static addMissingDefaultItems(items: IDEItem[]): IDEItem[] {
    const existingIds = new Set(items.map((item) => item.id));
    const rootFoldersByName = new Map(
      items
        .filter((item) => item.type === 'folder' && !item.parentId)
        .map((item) => [item.name, item.id]),
    );
    const examplesFolderId = existingIds.has(EXAMPLES_FOLDER_ID)
      ? EXAMPLES_FOLDER_ID
      : rootFoldersByName.get('Examples') ?? EXAMPLES_FOLDER_ID;
    const existingExampleNames = new Set(
      items
        .filter((item) => item.type === 'file' && item.folderId === examplesFolderId)
        .map((item) => item.name),
    );
    const missingItems = this.getDefaultFiles()
      .filter((item) => !existingIds.has(item.id))
      .filter((item) => item.type === 'folder'
        ? !rootFoldersByName.has(item.name)
        : !existingExampleNames.has(item.name))
      .map((item) => item.type === 'file' ? { ...item, folderId: examplesFolderId } : item);

    return missingItems.length > 0 ? [...items, ...missingItems] : items;
  }

  static getDefaultFiles(): IDEItem[] {
    const now = new Date();
    return [
      {
        id: EXAMPLES_FOLDER_ID,
        name: 'Examples',
        type: 'folder',
        createdAt: now,
        updatedAt: now
      },
      {
        id: CONTRACTS_FOLDER_ID,
        name: 'Contracts',
        type: 'folder',
        createdAt: now,
        updatedAt: now
      },
      ...this.getExampleFiles(now),
    ];
  }

  private static getExampleFiles(now: Date): IDEFile[] {
    return [
      {
        id: 'hello-rho',
        name: 'hello.rho',
        content: HELLO_CONTRACT,
        folderId: EXAMPLES_FOLDER_ID,
        type: 'file',
        modified: false,
        createdAt: now,
        updatedAt: now
      },
      {
        id: 'counter-rho',
        name: 'counter.rho',
        content: `// A counter contract with a private state cell.
// Explore returns the values after three calls; Deploy stores the contract.

new return, state, counter in {
  state!(0) |

  contract counter(@step, ack) = {
    for (@value <- state) {
      state!(value + step) |
      ack!(value + step)
    }
  } |

  new first, second, third in {
    counter!(1, *first) |
    for (@value1 <- first) {
      counter!(2, *second) |
      for (@value2 <- second) {
        counter!(3, *third) |
        for (@value3 <- third) {
          return!({"after1": value1, "after2": value2, "after3": value3})
        }
      }
    }
  }
}`,
        folderId: EXAMPLES_FOLDER_ID,
        type: 'file',
        modified: false,
        createdAt: now,
        updatedAt: now
      },
      {
        id: 'collections-rho',
        name: 'collections.rho',
        content: `// Lists, sets, maps and pattern matching in one term.
// Explore returns a map with the computed values.

new return in {
  new names in {
    names!(["Alice", "Bob", "Carol"]) |
    for (@list <- names) {
      match list {
        [first ...rest] => {
          return!({
            "first": first,
            "count": rest.length() + 1,
            "unique": Set("a", "b", "a").size(),
            "network": {"name": "ASI Chain", "decimals": 18}
          })
        }
      }
    }
  }
}`,
        folderId: EXAMPLES_FOLDER_ID,
        type: 'file',
        modified: false,
        createdAt: now,
        updatedAt: now
      },
      {
        id: 'hash-rho',
        name: 'hash.rho',
        content: `// Hash a message with the node's SHA-256 system channel.
// Explore returns the digest as a hex string.

new return, sha256(\`rho:crypto:sha256Hash\`) in {
  new digest in {
    sha256!("ASI Chain".toUtf8Bytes(), *digest) |
    for (@bytes <- digest) {
      return!(bytes.bytesToHex())
    }
  }
}`,
        folderId: EXAMPLES_FOLDER_ID,
        type: 'file',
        modified: false,
        createdAt: now,
        updatedAt: now
      },
      {
        id: 'token-metadata-rho',
        name: 'token-metadata.rho',
        content: `// Read the native token metadata from the on-chain TokenMetadata contract.
// Explore returns (name, symbol, decimals) or a message if the contract is absent.

new return, lookup(\`rho:registry:lookup\`), metadataCh in {
  lookup!(\`rho:system:tokenMetadata\`, *metadataCh) |
  for (@result <- metadataCh) {
    match result {
      (true, TokenMetadata) => {
        @TokenMetadata!("all", *return)
      }
      _ => {
        return!("TokenMetadata is not available on this network.")
      }
    }
  }
}`,
        folderId: EXAMPLES_FOLDER_ID,
        type: 'file',
        modified: false,
        createdAt: now,
        updatedAt: now
      },
      {
        id: 'registry-rho',
        name: 'registry.rho',
        content: `// Publish a greeter contract in the on-chain registry.
// Explore returns the generated rho:id URI. A real deploy also publishes it,
// but the wallet console does not show the URI yet.

new return, insert(\`rho:registry:insertArbitrary\`) in {
  new greeter in {
    contract greeter(@name, ack) = {
      ack!("Hello, " ++ name ++ "!")
    } |
    insert!(bundle+{*greeter}, *return)
  }
}`,
        folderId: EXAMPLES_FOLDER_ID,
        type: 'file',
        modified: false,
        createdAt: now,
        updatedAt: now
      },
    ];
  }

  static exportFile(file: IDEFile): void {
    const blob = new Blob([file.content], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  static async importFile(file: File): Promise<IDEFile> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const content = e.target?.result as string;
        const now = new Date();
        const ideFile: IDEFile = {
          id: `file-${Date.now()}`,
          name: file.name,
          content,
          type: 'file',
          modified: false,
          createdAt: now,
          updatedAt: now
        };
        resolve(ideFile);
      };
      reader.onerror = reject;
      reader.readAsText(file);
    });
  }

  static exportWorkspace(files: IDEItem[]): void {
    const workspace = {
      version: '1.0',
      examplesVersion: this.EXAMPLES_VERSION,
      exportedAt: new Date().toISOString(),
      files: files.filter(item => item.type === 'file'),
      folders: files.filter(item => item.type === 'folder')
    };
    
    const blob = new Blob([JSON.stringify(workspace, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `asi-wallet-workspace-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  static async importWorkspace(file: File): Promise<IDEItem[]> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        try {
          const content = e.target?.result as string;
          const workspace = JSON.parse(content);
          
          if (!workspace.files || !workspace.folders) {
            throw new Error('Invalid workspace format');
          }
          
          const items: IDEItem[] = [
            ...workspace.folders.map((folder: any) => ({
              ...folder,
              createdAt: new Date(folder.createdAt),
              updatedAt: new Date(folder.updatedAt)
            })),
            ...workspace.files.map((file: any) => ({
              ...file,
              createdAt: new Date(file.createdAt),
              updatedAt: new Date(file.updatedAt)
            }))
          ];
          
          resolve(workspace.examplesVersion === this.EXAMPLES_VERSION
            ? items
            : this.migrateExamples(items, workspace.examplesVersion));
        } catch (error) {
          reject(new Error('Failed to parse workspace file'));
        }
      };
      reader.onerror = reject;
      reader.readAsText(file);
    });
  }

  static saveWorkspaceState(state: any): void {
    try {
      localStorage.setItem(this.WORKSPACE_KEY, JSON.stringify(state));
    } catch (error) {
      console.error('Error saving IDE workspace state:', error);
    }
  }

  static loadWorkspaceState(): any {
    try {
      const stored = localStorage.getItem(this.WORKSPACE_KEY);
      return stored ? JSON.parse(stored) : null;
    } catch {
      return null;
    }
  }
}

export default IDEStorageService;

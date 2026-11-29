import { createStores, DB_VERSION } from "../IndexedDBAdapter";

interface IMockDatabase {
    db: IDBDatabase;
    names: Set<string>;
    createObjectStore: jest.Mock;
    deleteObjectStore: jest.Mock;
    state: { accountsStore: { createIndex: jest.Mock } | null };
}

const createMockDatabase = (initialStores: string[]): IMockDatabase => {
    const names = new Set(initialStores);
    const state: { accountsStore: { createIndex: jest.Mock } | null } = {
        accountsStore: null,
    };
    const createObjectStore = jest.fn((name: string) => {
        names.add(name);
        const store = { createIndex: jest.fn() };

        if (name === "accounts") {
            state.accountsStore = store;
        }

        return store;
    });
    const deleteObjectStore = jest.fn((name: string) => {
        names.delete(name);
    });

    return {
        db: {
            objectStoreNames: {
                contains: (name: string) => names.has(name),
            },
            createObjectStore,
            deleteObjectStore,
        } as unknown as IDBDatabase,
        names,
        createObjectStore,
        deleteObjectStore,
        state,
    };
};

describe("IndexedDBAdapter upgrade", () => {
    it("uses database version 4", () => {
        expect(DB_VERSION).toBe(4);
    });

    it("drops the legacy sessions store from an existing v3 profile", () => {
        const { db, names, createObjectStore, deleteObjectStore } =
            createMockDatabase(["accounts", "settings", "general", "sessions"]);

        createStores(db);

        expect(deleteObjectStore).toHaveBeenCalledTimes(1);
        expect(deleteObjectStore).toHaveBeenCalledWith("sessions");
        expect(createObjectStore).not.toHaveBeenCalled();
        expect(names).toEqual(new Set(["accounts", "settings", "general"]));
    });

    it("keeps account and rate-limit stores untouched during the upgrade", () => {
        const { db, createObjectStore, deleteObjectStore } =
            createMockDatabase(["accounts", "settings", "general", "sessions"]);

        createStores(db);

        expect(deleteObjectStore.mock.calls).toEqual([["sessions"]]);
        expect(createObjectStore.mock.calls).toEqual([]);
    });

    it("creates the missing stores for an empty profile", () => {
        const { db, names, createObjectStore, deleteObjectStore, state } =
            createMockDatabase([]);

        createStores(db);

        expect(createObjectStore.mock.calls.map(([name]) => name)).toEqual([
            "accounts",
            "settings",
            "general",
        ]);
        expect(state.accountsStore).not.toBeNull();
        expect(
            (state.accountsStore as { createIndex: jest.Mock }).createIndex,
        ).toHaveBeenCalledWith("userId", "userId", { unique: false });
        expect(deleteObjectStore).not.toHaveBeenCalled();
        expect(names).toEqual(new Set(["accounts", "settings", "general"]));
    });

    it("adds only the stores a partial profile is missing", () => {
        const { db, names, createObjectStore } = createMockDatabase([
            "accounts",
        ]);

        createStores(db);

        expect(createObjectStore.mock.calls.map(([name]) => name)).toEqual([
            "settings",
            "general",
        ]);
        expect(names).toEqual(new Set(["accounts", "settings", "general"]));
    });
});

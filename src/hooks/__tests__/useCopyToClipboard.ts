import { act, renderHook } from "@testing-library/react";
import { useCopyToClipboard } from "../useCopyToClipboard";

interface IPendingWrite {
    resolve: () => void;
    reject: () => void;
}

const installClipboard = () => {
    const calls: string[] = [];
    const pending: IPendingWrite[] = [];
    const writeText = jest.fn((value: string) => {
        calls.push(value);

        return new Promise<void>((resolve, reject) => {
            pending.push({
                resolve,
                reject: () => reject(new Error("denied")),
            });
        });
    });

    Object.defineProperty(navigator, "clipboard", {
        value: { writeText },
        configurable: true,
    });

    return { calls, pending, writeText };
};

const tick = async (ms: number = 0): Promise<void> => {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
    });
};

const flush = async (): Promise<void> => {
    await act(async () => {
        for (let i = 0; i < 10; i++) {
            await Promise.resolve();
        }
    });
};

describe("useCopyToClipboard", () => {
    afterEach(() => {
        jest.useRealTimers();
    });

    it("reports copied and clears the status after the duration", async () => {
        const clipboard = installClipboard();
        const { result } = renderHook(() => useCopyToClipboard(30, "t-basic"));

        act(() => result.current.copy("A"));
        await tick();
        clipboard.pending[0].resolve();
        await tick();

        expect(result.current.result).toEqual({ value: "A", status: "copied" });

        await tick(60);

        expect(result.current.result).toBeNull();
    });

    it("rewrites the clipboard when the same value is copied again", async () => {
        const clipboard = installClipboard();
        const { result } = renderHook(() => useCopyToClipboard(1000, "t-repeat"));

        act(() => result.current.copy("A"));
        await tick();
        clipboard.pending[0].resolve();
        await tick();
        act(() => result.current.copy("A"));
        await tick();

        expect(clipboard.writeText).toHaveBeenCalledTimes(2);
        clipboard.pending[1].resolve();
        await tick();
    });

    it("lets the latest request win while an earlier write is pending", async () => {
        const clipboard = installClipboard();
        const { result } = renderHook(() => ({
            a: useCopyToClipboard(1000, "t-race"),
            b: useCopyToClipboard(1000, "t-race"),
        }));

        act(() => result.current.a.copy("A"));
        await tick();
        act(() => result.current.b.copy("B"));
        await tick();

        expect(clipboard.calls).toEqual(["A"]);

        clipboard.pending[0].resolve();
        await tick();

        expect(clipboard.calls).toEqual(["A", "B"]);

        clipboard.pending[1].resolve();
        await tick();

        const expected = { value: "B", status: "copied" };

        expect(result.current.a.result).toEqual(expected);
        expect(result.current.b.result).toEqual(expected);
    });

    it("reports a failed write", async () => {
        const clipboard = installClipboard();
        const { result } = renderHook(() => useCopyToClipboard(1000, "t-fail"));

        act(() => result.current.copy("A"));
        await tick();
        clipboard.pending[0].reject();
        await tick();

        expect(result.current.result).toEqual({ value: "A", status: "failed" });
    });

    it("keeps copies without a channel isolated", async () => {
        const clipboard = installClipboard();
        const { result } = renderHook(() => ({
            shared: useCopyToClipboard(1000, "t-isolated"),
            plain: useCopyToClipboard(1000),
        }));

        act(() => result.current.shared.copy("A"));
        await tick();
        clipboard.pending[0].resolve();
        await tick();

        expect(result.current.shared.result?.value).toBe("A");
        expect(result.current.plain.result).toBeNull();
    });

    it("does not block later copies when a write never settles", async () => {
        jest.useFakeTimers();
        const clipboard = installClipboard();
        const { result } = renderHook(() => useCopyToClipboard(1000, "t-hang"));

        act(() => result.current.copy("A"));
        await flush();
        act(() => result.current.copy("B"));
        await flush();

        expect(clipboard.calls).toEqual(["A"]);

        await act(async () => {
            jest.advanceTimersByTime(3000);
        });
        await flush();

        expect(clipboard.calls).toEqual(["A", "B"]);

        clipboard.pending[1].resolve();
        await flush();

        expect(result.current.result).toEqual({ value: "B", status: "copied" });
    });
});

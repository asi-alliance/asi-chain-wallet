import { useEffect, useState, useSyncExternalStore } from "react";
import { useSelector } from "react-redux";
import type { RootState } from "store";

const subscribe = (listener: () => void) => {
    document.addEventListener("visibilitychange", listener);
    return () => document.removeEventListener("visibilitychange", listener);
};

export const usePageVisible = () =>
    useSyncExternalStore(subscribe, () => !document.hidden);

// A short tab switch should not remount a non-polling query. Defer the
// initial subscription and any new revision until the page is visible.
export const useVisibleSubscription = (revision: string | number | symbol) => {
    const visible = usePageVisible();
    const session = useSelector((state: RootState) => state.walletsStore.sessionRevision);
    const [seen, setSeen] = useState<{ revision: typeof revision; session: number }>();
    const active = seen?.revision === revision && seen.session === session;
    useEffect(() => {
        if (visible && !active) setSeen({ revision, session });
        else if (!visible && !active) setSeen(undefined);
    }, [visible, active, revision, session]);
    return { visible, skip: !visible && !active };
};

import { useCallback, useEffect, useRef } from "react";
import { usePageVisible } from "hooks/usePageVisible";

type Listener = (visible: boolean) => void;

// Both account grids share the viewport observer. Re-observe on tab return
// so a card must remain on screen for a new, uninterrupted dwell period.
export const useCardObserver = () => {
    const visible = usePageVisible();
    const listeners = useRef(new Map<Element, Listener>());
    const observer = useRef<IntersectionObserver>();

    useEffect(() => {
        if (!visible || typeof IntersectionObserver === "undefined") return;
        const cards = listeners.current;
        const current = new IntersectionObserver((entries) => {
            if (observer.current !== current) return;
            for (const entry of entries) {
                cards.get(entry.target)?.(entry.isIntersecting);
            }
        });
        observer.current = current;
        cards.forEach((_, card) => current.observe(card));
        return () => {
            current.disconnect();
            observer.current = undefined;
            cards.forEach((notify) => notify(false));
        };
    }, [visible]);

    return useCallback((card: Element, notify: Listener) => {
        let timer: number | undefined;
        listeners.current.set(card, (intersecting) => {
            window.clearTimeout(timer);
            if (intersecting) {
                timer = window.setTimeout(() => notify(true), 300);
            } else {
                notify(false);
            }
        });
        observer.current?.observe(card);
        return () => {
            window.clearTimeout(timer);
            observer.current?.unobserve(card);
            listeners.current.delete(card);
        };
    }, []);
};

export function readHttpUrl(value?: string): string | undefined {
    const input = value?.trim();
    if (!input) return;
    try {
        const url = new URL(input);
        if ((url.protocol === "https:" || url.protocol === "http:") &&
            !url.username && !url.password && !url.href.includes("?") && !url.href.includes("#")) {
            return url.href.replace(/\/$/, "");
        }
    } catch {
        return;
    }
}

export function readBridgeApiBase(value: string): string | undefined {
    if (/^\/(?!\/)[a-zA-Z0-9_/-]+$/.test(value)) {
        return value.replace(/\/$/, "");
    }
    return readHttpUrl(value);
}

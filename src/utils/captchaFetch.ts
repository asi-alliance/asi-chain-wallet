import { walletEnv } from "config/walletEnv";
type CaptchaFetch = (path: RequestInfo | URL, init: RequestInit) => Promise<Response>;

type CaptchaSdk = {
    AwsWafCaptcha?: {
        renderCaptcha(container: HTMLElement, options: {
            apiKey: string;
            dynamicWidth: boolean;
            skipTitle: boolean;
            onLoad: () => void;
            onSuccess: () => void;
            onError: (error: unknown) => void;
            onPuzzleTimeout: () => void;
        }): void;
    };
    AwsWafIntegration?: { fetch: CaptchaFetch };
};

export class CaptchaCancelledError extends Error {
    constructor() {
        super("CAPTCHA cancelled");
        this.name = "CaptchaCancelledError";
    }
}

let sdkLoad: Promise<Required<CaptchaSdk>> | undefined;

const loadCaptcha = (scriptUrl: string): Promise<Required<CaptchaSdk>> => {
    const browser = window as Window & CaptchaSdk;
    if (browser.AwsWafCaptcha && browser.AwsWafIntegration) {
        return Promise.resolve({
            AwsWafCaptcha: browser.AwsWafCaptcha,
            AwsWafIntegration: browser.AwsWafIntegration,
        });
    }

    if (!sdkLoad) {
        sdkLoad = new Promise<Required<CaptchaSdk>>((resolve, reject) => {
            const script = document.createElement("script");
            script.src = scriptUrl;
            script.async = true;

            const finish = (error?: Error) => {
                window.clearInterval(interval);
                window.clearTimeout(timeout);
                script.removeEventListener("error", onError);
                if (error) {
                    script.remove();
                    reject(error);
                }
            };
            const onError = () => finish(new Error("Could not load CAPTCHA"));
            const interval = window.setInterval(() => {
                const { AwsWafCaptcha, AwsWafIntegration } = browser;
                if (AwsWafCaptcha && AwsWafIntegration) {
                    finish();
                    resolve({ AwsWafCaptcha, AwsWafIntegration });
                }
            }, 50);
            const timeout = window.setTimeout(onError, 10000);

            script.addEventListener("error", onError);
            document.head.append(script);
        }).catch((error: unknown) => {
            sdkLoad = undefined;
            throw error;
        });
    }

    return sdkLoad;
};

const createCaptchaFetchHandler = (
    { API_KEY, JSAPI_URL, captchaContainerId }: {
        API_KEY: string;
        JSAPI_URL: string;
        captchaContainerId: string;
    }
): CaptchaFetch => async (path, init) => {
    const dialog = document.createElement("dialog");
    dialog.setAttribute("aria-label", "CAPTCHA verification");
    Object.assign(dialog.style, {
        position: "fixed",
        inset: "0",
        margin: "auto",
        width: "calc(300px + 2rem)",
        maxWidth: "calc(100% - 2rem)",
        boxSizing: "border-box",
        maxHeight: "calc(100% - 2rem)",
        padding: "1rem",
        border: "none",
        borderRadius: "0.5rem",
        background: "#fff",
        color: "#0d1012",
    });

    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.textContent = "×";
    closeButton.setAttribute("aria-label", "Close CAPTCHA");
    Object.assign(closeButton.style, {
        display: "grid",
        flexShrink: "0",
        placeItems: "center",
        width: "2rem",
        height: "2rem",
        margin: "0",
        padding: "0",
        border: "none",
        borderRadius: "0.25rem",
        background: "transparent",
        color: "inherit",
        fontSize: "1.5rem",
        lineHeight: "1",
        cursor: "pointer",
    });

    const title = document.createElement("h2");
    title.textContent = "Let's confirm you are human";
    Object.assign(title.style, {
        margin: "0",
        minWidth: "0",
        overflowWrap: "anywhere",
        fontSize: "1rem",
        lineHeight: "1.25",
        fontWeight: "600",
    });

    const header = document.createElement("div");
    Object.assign(header.style, {
        display: "none",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "0.5rem",
        minHeight: "2rem",
        marginBottom: "0.5rem",
    });
    header.append(title, closeButton);

    const loader = document.createElement("div");
    loader.setAttribute("role", "status");
    loader.setAttribute("aria-label", "Loading CAPTCHA");
    Object.assign(loader.style, {
        width: "1.75rem",
        height: "1.75rem",
        margin: "0.75rem auto",
        border: "2px solid #d6dade",
        borderTopColor: "currentColor",
        borderRadius: "50%",
    });

    const puzzle = document.createElement("div");
    Object.assign(puzzle.style, {
        display: "grid",
        justifyItems: "center",
        width: "100%",
        margin: "0 auto",
        visibility: "hidden",
    });
    dialog.append(loader, header, puzzle);
    (document.getElementById(captchaContainerId) ?? document.body).append(dialog);

    const spin = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
        ? undefined
        : loader.animate?.([{ transform: "rotate(0deg)" }, { transform: "rotate(360deg)" }], {
            duration: 750,
            iterations: Infinity,
        });

    let integration: Required<CaptchaSdk>["AwsWafIntegration"];
    try {
        integration = await new Promise<Required<CaptchaSdk>["AwsWafIntegration"]>((resolve, reject) => {
            const cancel = () => reject(new CaptchaCancelledError());
            closeButton.addEventListener("click", cancel);
            dialog.addEventListener("close", cancel);
            dialog.addEventListener("cancel", (event) => {
                event.preventDefault();
                cancel();
            });
            dialog.showModal();

            loadCaptcha(JSAPI_URL).then(({ AwsWafCaptcha, AwsWafIntegration }) => {
                if (!dialog.open) {
                    return;
                }
                AwsWafCaptcha.renderCaptcha(puzzle, {
                    apiKey: API_KEY,
                    dynamicWidth: true,
                    skipTitle: true,
                    onLoad: () => {
                        if (!dialog.open || !loader.isConnected) {
                            return;
                        }
                        spin?.cancel();
                        loader.remove();
                        header.style.display = "flex";
                        puzzle.style.visibility = "visible";
                        if (document.activeElement === dialog) {
                            closeButton.focus();
                        }
                    },
                    onSuccess: () => resolve(AwsWafIntegration),
                    onError: reject,
                    onPuzzleTimeout: () => reject(new Error("CAPTCHA timeout")),
                });
            }).catch(reject);
        });
    } finally {
        spin?.cancel();
        if (dialog.open) {
            dialog.close();
        }
        dialog.remove();
    }

    return integration.fetch(path, init);
};

export const getCaptchaFetch = () => {
    const keys = {
        JSAPI_URL: walletEnv.REACT_APP_JSAPI_URL,
        CAPTCHA_TOKEN: walletEnv.REACT_APP_CAPTCHA_TOKEN
    }

    if (!keys.CAPTCHA_TOKEN || !keys.JSAPI_URL) {
        console.warn("Captcha configuration is not provided");
        return fetch;
    }

    const captchaFetch = createCaptchaFetchHandler({
        API_KEY: keys.CAPTCHA_TOKEN,
        JSAPI_URL: keys.JSAPI_URL,
        captchaContainerId: "captchaContainer",
    });

    return captchaFetch;
}
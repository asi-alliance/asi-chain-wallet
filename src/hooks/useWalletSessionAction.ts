import { useState } from "react";
import {
    getWalletActionErrorMessage,
    isInvalidPasswordError,
    isWalletLockedError,
} from "sdk";
import { useAppDispatch } from "store/hooks";
import {
    captureWalletSelectionGuard,
    checkWalletUnlocked,
} from "store/WalletsStore/thunks";

const DEFAULT_ERROR_FALLBACK = "Operation failed";
const WALLET_NOT_OPENED_MESSAGE = "Wallet is not opened. Please login again.";

export interface IPasswordPromptProps {
    isOpen: boolean;
    loading: boolean;
    error: string;
    onConfirm: (password: string) => void;
    onClose: () => void;
}

export interface IWalletSessionActionOptions<TResult> {
    walletId: string | undefined;
    action: (password?: string) => Promise<TResult>;
    onSuccess?: (result: TResult) => void;
    onError?: (message: string, error?: unknown) => void;
    errorFallback?: string;
}

export interface IWalletSessionAction {
    run: () => Promise<void>;
    openPasswordPrompt: () => void;
    isRunning: boolean;
    passwordPrompt: IPasswordPromptProps;
}

export const useWalletSessionAction = <TResult>({
    walletId,
    action,
    onSuccess,
    onError,
    errorFallback = DEFAULT_ERROR_FALLBACK,
}: IWalletSessionActionOptions<TResult>): IWalletSessionAction => {
    const dispatch = useAppDispatch();
    const [isRunning, setIsRunning] = useState(false);
    const [isPasswordPromptOpen, setIsPasswordPromptOpen] = useState(false);
    const [passwordError, setPasswordError] = useState("");

    const openPasswordPrompt = (): void => {
        setPasswordError("");
        setIsPasswordPromptOpen(true);
    };

    const execute = async (password?: string): Promise<void> => {
        if (!walletId) {
            onError?.(WALLET_NOT_OPENED_MESSAGE);

            return;
        }

        if (
            password === undefined &&
            !dispatch(checkWalletUnlocked(walletId))
        ) {
            openPasswordPrompt();

            return;
        }

        setIsRunning(true);
        setPasswordError("");

        const isCurrentSelection = dispatch(captureWalletSelectionGuard());

        try {
            const result: TResult = await action(password);

            setIsPasswordPromptOpen(false);

            if (isCurrentSelection()) {
                onSuccess?.(result);
            }
        } catch (error: unknown) {
            if (!isCurrentSelection()) {
                return;
            }

            if (password === undefined && isWalletLockedError(error)) {
                openPasswordPrompt();

                return;
            }

            const message: string = getWalletActionErrorMessage(
                error,
                errorFallback,
            );

            if (password === undefined) {
                onError?.(message, error);

                return;
            }

            if (isInvalidPasswordError(error)) {
                setPasswordError(message);

                return;
            }

            setIsPasswordPromptOpen(false);
            onError?.(message, error);
        } finally {
            setIsRunning(false);
        }
    };

    const closePasswordPrompt = (): void => {
        setIsPasswordPromptOpen(false);
        setPasswordError("");
    };

    return {
        run: () => execute(),
        openPasswordPrompt,
        isRunning,
        passwordPrompt: {
            isOpen: isPasswordPromptOpen,
            loading: isRunning && isPasswordPromptOpen,
            error: passwordError,
            onConfirm: (password: string) => {
                execute(password);
            },
            onClose: closePasswordPrompt,
        },
    };
};

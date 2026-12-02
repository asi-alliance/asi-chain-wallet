const submissionFailureListeners: Map<
    string,
    Set<(error: unknown) => void>
> = new Map();

export const subscribeToSubmissionFailure = (
    operationId: string,
    listener: (error: unknown) => void,
): (() => void) => {
    const listeners: Set<(error: unknown) => void> =
        submissionFailureListeners.get(operationId) ?? new Set();

    listeners.add(listener);
    submissionFailureListeners.set(operationId, listeners);

    return (): void => {
        listeners.delete(listener);

        if (!listeners.size) {
            submissionFailureListeners.delete(operationId);
        }
    };
};

export const notifySubmissionFailure = (
    operationId: string,
    error: unknown,
): void => {
    submissionFailureListeners.get(operationId)?.forEach(
        (listener) => listener(error),
    );
};

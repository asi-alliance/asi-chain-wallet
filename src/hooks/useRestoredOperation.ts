import { useLayoutEffect, useRef } from "react";
import { useSelector } from "react-redux";
import { RootState } from "store";
import { selectLatestAccountOperation } from "store/NetworkActivity";
import { subscribeToSubmissionFailure } from "store/NetworkActivity/helpers";
import {
    selectSelectedAccountId,
    selectSelectedNetworkId,
} from "store/WalletsStore";
import { getWalletActionErrorMessage } from "sdk";
import { OperationKind, OperationStage, TOperation } from "types/operations";

interface IRestoreCallbacks {
    onRestore: (transactionId: string) => void;
    onScopeChange: () => void;
    onFailure: (message: string, error: unknown) => void;
}

export const useRestoredOperation = (
    kind: OperationKind,
    callbacks: IRestoreCallbacks,
): boolean => {
    const accountId = useSelector(selectSelectedAccountId);
    const networkId = useSelector(selectSelectedNetworkId);
    const operation: TOperation | null = useSelector(
        (state: RootState): TOperation | null =>
            accountId
                ? selectLatestAccountOperation(state, {
                      kind,
                      networkId,
                      accountId,
                  })
                : null,
    );

    const scope: string = JSON.stringify([kind, networkId, accountId]);
    const tracked = useRef({
        scope,
        id: operation?.id ?? null,
        restoreAfterFailure: false,
    });
    const callbacksRef = useRef(callbacks);

    useLayoutEffect(() => {
        callbacksRef.current = callbacks;
    }, [callbacks]);

    useLayoutEffect(() => {
        if (tracked.current.scope !== scope) {
            tracked.current = {
                scope,
                id: operation?.id ?? null,
                restoreAfterFailure: false,
            };

            callbacksRef.current.onScopeChange();
        }

        if (
            tracked.current.restoreAfterFailure &&
            operation?.id !== tracked.current.id
        ) {
            tracked.current.id = operation?.id ?? null;
            tracked.current.restoreAfterFailure = false;
        }

        if (!operation || operation.id !== tracked.current.id) {
            return;
        }

        if (operation.stage === OperationStage.AWAITING_CONFIRMATION) {
            tracked.current.id = null;
            callbacksRef.current.onRestore(operation.transactionId);

            return;
        }

        return subscribeToSubmissionFailure(
            operation.id,
            (error: unknown): void => {
                tracked.current.restoreAfterFailure = true;

                callbacksRef.current.onFailure(
                    getWalletActionErrorMessage(error, "Operation failed"),
                    error,
                );
            },
        );
    }, [operation, scope]);

    return (
        operation?.stage === OperationStage.SIGNING ||
        operation?.stage === OperationStage.SUBMITTING
    );
};

import { TAppThunk } from "store/appThunk";
import {
    operationSettled,
    operationStarted,
    selectOperationById,
} from "store/NetworkActivity";
import { OperationStage, TOperationStart } from "types/operations";
import { notifySubmissionFailure } from "./helpers";

export const runRegisteredOperation =
    <TResult>(
        operation: TOperationStart,
        run: (operationId: string) => Promise<TResult>,
    ): TAppThunk<Promise<TResult>> =>
    async (dispatch, getState) => {
        const startAction = operationStarted(operation);
        const operationId: string = startAction.payload.id;

        dispatch(startAction);

        try {
            return await run(operationId);
        } catch (error: unknown) {
            notifySubmissionFailure(operationId, error);

            const currentOperation = selectOperationById(
                getState(),
                operationId,
            );

            if (
                currentOperation?.stage !== OperationStage.AWAITING_BRIDGE_SOURCE &&
                currentOperation?.stage !== OperationStage.AWAITING_EVM_APPROVAL
            ) {
                dispatch(operationSettled(operationId));
            }

            throw error;
        }
    };

import { useSelector } from "react-redux";
import { useAppDispatch } from "store/hooks";
import { selectSelectedAccountId } from "store/WalletsStore";
import { selectAccount } from "store/WalletsStore/thunks";
import { useOperationGuard } from "./useOperationGuard";

export const useAccountSelection = (onAccountSelected?: () => void) => {
    const dispatch = useAppDispatch();
    const selectedAccountId = useSelector(selectSelectedAccountId);

    const switchAccount = (accountId: string): void => {
        dispatch(selectAccount(accountId));
        onAccountSelected?.();
    };

    const { run, prompt } = useOperationGuard(switchAccount);

    const requestSelect = (accountId: string): void => {
        if (accountId === selectedAccountId) {
            switchAccount(accountId);

            return;
        }

        run(accountId);
    };

    return { selectedAccountId, requestSelect, prompt };
};

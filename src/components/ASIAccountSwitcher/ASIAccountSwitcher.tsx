import React, { CSSProperties, useMemo } from "react";
import { useSelector } from "react-redux";
import { useAppDispatch } from "store/hooks";
import { selectAccounts } from "store/WalletsStore";
import { walletsApi, WalletsApiTags } from "store/WalletsStore/api";
import { AccountSwitcher, AccountView } from "components/AccountSwitcher";
import {
    OperationInProgressModal,
    SWITCH_ACCOUNT_OPERATION_PROMPT,
} from "components/OperationInProgressModal";
import { useAccountSelection } from "hooks";

interface IASIAccountSwitcherProps {
    adaptive?: boolean;
    layout?: "horizontal" | "vertical";
    fullWidth?: boolean;
    listDirection?: "top" | "bottom";
    wrapperStyle?: CSSProperties;
}

export const ASIAccountSwitcher: React.FC<IASIAccountSwitcherProps> = (
    props,
) => {
    const dispatch = useAppDispatch();
    const accounts = useSelector(selectAccounts);

    const accountViews: AccountView[] = useMemo(
        () =>
            accounts.map((account) => ({
                id: account.id,
                name: account.name,
                address: account.address,
            })),
        [accounts],
    );

    const refreshBalances = () => {
        dispatch(
            walletsApi.util.invalidateTags(
                accounts.map((account) => ({
                    type: WalletsApiTags.BALANCE,
                    id: account.id,
                })),
            ),
        );
    };

    const { selectedAccountId, requestSelect, prompt } =
        useAccountSelection(refreshBalances);

    return (
        <>
            <AccountSwitcher
                accounts={accountViews}
                selectedId={selectedAccountId ?? undefined}
                onSelect={requestSelect}
                onOpen={refreshBalances}
                {...props}
            />
            <OperationInProgressModal
                {...prompt}
                {...SWITCH_ACCOUNT_OPERATION_PROMPT}
            />
        </>
    );
};

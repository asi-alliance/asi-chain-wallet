import { CSSProperties, ReactElement } from "react";
import { useSelector } from "react-redux";
import { selectSelectedNetworkRevision } from "store/WalletsStore";
import { useAppDispatch } from "store/hooks";
import { refreshBalanceOnce } from "store/WalletsStore/thunks";
import { useGetBalanceQuery } from "store/WalletsStore/api";
import { AccountBalance } from "components/AccountBalance";
import { IAccountMeta } from "types/wallet";

interface IASIAccountBalanceProps {
    account: IAccountMeta;
    cacheOnly?: boolean;
    pollingInterval?: number;
    isSelected?: boolean;
    neutralAmount?: boolean;
    style?: CSSProperties;
    onBalanceUpdate?: () => void;
}

export const ASIAccountBalance = ({
    account,
    cacheOnly = false,
    pollingInterval,
    isSelected = false,
    neutralAmount = false,
    style,
    onBalanceUpdate,
}: IASIAccountBalanceProps): ReactElement => {
    const networkRevision = useSelector(selectSelectedNetworkRevision);
    const dispatch = useAppDispatch();
    const args = { accountId: account.id, networkRevision };
    const { currentData: balance, isFetching, fulfilledTimeStamp } =
        useGetBalanceQuery(args, { cacheOnly, pollingInterval });

    const handleRefresh = () => {
        void dispatch(refreshBalanceOnce(args));
        onBalanceUpdate?.();
    };

    return (
        <AccountBalance
            balance={balance}
            updatedAt={cacheOnly ? fulfilledTimeStamp : undefined}
            loading={isFetching}
            onRefresh={handleRefresh}
            isSelected={isSelected}
            neutralAmount={neutralAmount}
            style={style}
            refreshButtonId={`refresh-balance-account-${account.id}`}
            refreshAriaLabel={`Refresh balance, ${account.name}`}
        />
    );
};

import { CSSProperties, ReactElement } from "react";
import { useSelector } from "react-redux";
import { selectSelectedNetworkNativeTokenDecimals, selectSelectedNetworkRevision } from "store/WalletsStore";
import { useAppDispatch } from "store/hooks";
import { refreshBalanceOnce } from "store/WalletsStore/thunks";
import { type IQueryOptions, useGetBalanceQuery } from "store/WalletsStore/api";
import { AccountBalance } from "components/AccountBalance";
import { IAccountMeta } from "types/wallet";

interface IASIAccountBalanceProps extends IQueryOptions {
    account: IAccountMeta;
    previewVisible?: boolean;
    isSelected?: boolean;
    neutralAmount?: boolean;
    style?: CSSProperties;
    onBalanceUpdate?: () => void;
}

export const ASIAccountBalance = ({
    account,
    cacheOnly = false,
    previewVisible,
    pollingInterval,
    isSelected = false,
    neutralAmount = false,
    style,
    onBalanceUpdate,
}: IASIAccountBalanceProps): ReactElement => {
    const networkRevision = useSelector(selectSelectedNetworkRevision);
    const nativeTokenDecimals = useSelector(selectSelectedNetworkNativeTokenDecimals);
    const dispatch = useAppDispatch();
    const args = { accountId: account.id, networkRevision };
    const { currentData, isFetching, fulfilledTimeStamp, refreshPreview } =
        useGetBalanceQuery(args, { cacheOnly, pollingInterval, previewVisible });
    return (
        <AccountBalance
            isSelected={isSelected}
            neutralAmount={neutralAmount}
            nativeTokenDecimals={nativeTokenDecimals}
            style={style}
            balance={currentData}
            updatedAt={cacheOnly || previewVisible !== undefined ? fulfilledTimeStamp : undefined}
            loading={isFetching}
            refreshButtonId={`refresh-balance-account-${account.id}`}
            refreshAriaLabel={`Refresh balance, ${account.name}`}
            onRefresh={() => {
                if (refreshPreview) refreshPreview();
                else void dispatch(refreshBalanceOnce(args));
                onBalanceUpdate?.();
            }}
        />
    );
};

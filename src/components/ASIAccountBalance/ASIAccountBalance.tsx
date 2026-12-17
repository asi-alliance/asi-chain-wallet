import { ComponentProps, CSSProperties, ReactElement } from "react";
import { useSelector } from "react-redux";
import { selectSelectedNetworkRevision } from "store/WalletsStore";
import { useAppDispatch } from "store/hooks";
import { refreshBalanceOnce } from "store/WalletsStore/thunks";
import { type IAccountQueryArgs, type IQueryOptions, useGetBalanceQuery } from "store/WalletsStore/api";
import { AccountBalance } from "components/AccountBalance";
import { IAccountMeta } from "types/wallet";
import { useBalancePreview } from "store/WalletsStore/useBalancePreview";

interface IASIAccountBalanceProps extends IQueryOptions {
    account: IAccountMeta;
    previewVisible?: boolean;
    isSelected?: boolean;
    neutralAmount?: boolean;
    style?: CSSProperties;
    onBalanceUpdate?: () => void;
}

type BalanceProps = ComponentProps<typeof AccountBalance> & { args: IAccountQueryArgs };

const BalancePreview = ({ args, visible, ...props }: BalanceProps & { visible: boolean }) => {
    const preview = useBalancePreview(args, visible);
    return <AccountBalance {...props} {...preview} />;
};

const BalanceQuery = ({ args, cacheOnly, pollingInterval, ...props }: BalanceProps & IQueryOptions) => {
    const { currentData, isFetching, fulfilledTimeStamp } =
        useGetBalanceQuery(args, { cacheOnly, pollingInterval });
    return (
        <AccountBalance
            {...props}
            balance={currentData}
            updatedAt={cacheOnly ? fulfilledTimeStamp : undefined}
            loading={isFetching}
        />
    );
};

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
    const dispatch = useAppDispatch();
    const args = { accountId: account.id, networkRevision };
    const props = {
        args,
        isSelected,
        neutralAmount,
        style,
        refreshButtonId: `refresh-balance-account-${account.id}`,
        refreshAriaLabel: `Refresh balance, ${account.name}`,
        onRefresh: () => {
            void dispatch(refreshBalanceOnce(args));
            onBalanceUpdate?.();
        },
    };

    if (!cacheOnly && previewVisible !== undefined) {
        return <BalancePreview {...props} visible={previewVisible} />;
    }
    return <BalanceQuery {...props} cacheOnly={cacheOnly} pollingInterval={pollingInterval} />;
};

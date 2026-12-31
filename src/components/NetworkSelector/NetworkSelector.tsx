import React, { useMemo } from "react";
import { useDispatch, useSelector } from "react-redux";
import { AdaptiveSelect, ISelectOption, ISelectProps } from "components/Select";
import { AppDispatch } from "store";
import { selectNetworks, selectSelectedNetwork } from "store/WalletsStore";
import { selectNetwork } from "store/WalletsStore/thunks";
import {
    selectBusyNetworkIds,
    selectIsNetworkOperationPending,
} from "store/NetworkActivity";
import { Network } from "types/wallet";

type NetworkSelectorProps = Omit<
    ISelectProps,
    "value" | "onChange" | "options"
> & {
    builtinNetworkIds?: readonly string[];
    onSwitchError?: (error: string) => void;
};

export const NetworkSelector: React.FC<NetworkSelectorProps> = ({
    disabled = false,
    variant = "ghost",
    "aria-labelledby": ariaLabelledBy,
    builtinNetworkIds,
    onSwitchError,
    ...props
}) => {
    const dispatch = useDispatch<AppDispatch>();

    const networks = useSelector(selectNetworks);
    const selectedNetwork = useSelector(selectSelectedNetwork);

    const busyNetworkIds = useSelector(selectBusyNetworkIds);
    const isNetworkOperationPending = useSelector(
        selectIsNetworkOperationPending,
    );

    const handleNetworkChange = (networkId: string): void => {
        dispatch(selectNetwork({ id: networkId }))
            .unwrap()
            .catch((error: string) => {
                if (onSwitchError) {
                    onSwitchError(error);
                } else {
                    console.error("Failed to select network:", error);
                }
            });
    };

    const options: ISelectOption[] = useMemo(() => {
        const busyNetworkIdSet = new Set(busyNetworkIds);
        const isSelectedNetworkBusy = busyNetworkIdSet.has(
            selectedNetwork.id,
        );
        const isSwitchingBlocked =
            isNetworkOperationPending || isSelectedNetworkBusy;

        const availableNetworks = builtinNetworkIds
            ? networks.filter((network) => network.isDefault && builtinNetworkIds.includes(network.id))
            : networks;
        return availableNetworks.map((network: Network) => {
            const isBusy = busyNetworkIdSet.has(network.id);
            const isSelected = network.id === selectedNetwork.id;

            return {
                id: network.id,
                value: network.id,
                label: network.name,
                additionalLabel: isBusy ? "(busy)" : undefined,
                disabled: !isSelected && (isBusy || isSwitchingBlocked),
            };
        });
    }, [
        builtinNetworkIds,
        busyNetworkIds,
        isNetworkOperationPending,
        networks,
        selectedNetwork.id,
    ]);

    return (
        <AdaptiveSelect
            {...props}
            aria-labelledby={ariaLabelledBy}
            value={selectedNetwork.id}
            onChange={handleNetworkChange}
            disabled={disabled}
            options={options}
            variant={variant}
        />
    );
};

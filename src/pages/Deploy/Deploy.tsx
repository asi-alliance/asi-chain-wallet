import React, { useLayoutEffect, useRef, useState } from "react";
import { useSelector } from "react-redux";
import { useNavigate } from "react-router-dom";
import styled from "styled-components";
import { RootState } from "store";
import {
    selectAccountById,
    selectSelectedAccountId,
    selectSelectedNetwork,
    selectPhloTermsRevision,
} from "store/WalletsStore";
import { useGetPhloTermsQuery } from "store/WalletsStore/api";
import { selectIsNetworkOperationPending } from "store/NetworkActivity";
import {
    Card,
    CardHeader,
    CardTitle,
    CardContent,
    Button,
    Input,
} from "components";
import { Select } from "components/Select";
import { ISelectOption } from "components/Select/Select";
import { DeployLiteModeWidget } from "components/DeployLiteModeWidget";
import { DeployProModeWidget } from "components/DeployProModeWidget";
import { useScreen } from "hooks/";
import {
    getPhloLimitError,
    getPhloPriceError,
    getPhloSettingsError,
} from "utils/deployFees";
import {
    formatGroupedInteger,
    stripIntegerGrouping,
} from "utils/formatNumbers";

const DeployContainer = styled.div`
    width: 100%;
`;

const ModePanel = styled.div<{ $active: boolean }>`
    display: ${({ $active }) => ($active ? "block" : "none")};
`;

const DeployHeader = styled.div`
    display: flex;
    align-items: flex-start;
    width: 100%;
    flex-wrap: wrap;
    gap: ${({ theme }) => theme.spacing["3xl"]};
    margin-bottom: ${({ theme }) => theme.spacing["4xl"]};

    @media (max-width: ${({ theme }) => theme.breakpoints.laptop}) {
        align-items: stretch;
    }
`;

const FormGroup = styled.div`
    min-width: 200px;

    @media (max-width: 1024px) {
        width: 100%;
    }
`;

const FormRow = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: ${({ theme }) => theme.spacing.xl};
    align-items: flex-start;

    @media (max-width: ${({ theme }) => theme.breakpoints.laptop}) {
        flex-direction: column;
        align-items: stretch;
        width: 100%;
    }
`;

const Label = styled.label`
    display: block;
    margin-bottom: ${({ theme }) => theme.control.labelGap};
    font-size: ${({ theme }) => theme.typography.size.sm};
    font-weight: 500;
    line-height: ${({ theme }) => theme.typography.lineHeight.sm};
    color: ${({ theme }) => theme.text.primary};
`;

const DeployHeaderActions = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: ${({ theme }) => theme.spacing["3xl"]};
    padding-top: ${({ theme }) =>
        `calc(${theme.typography.lineHeight.sm} + ${theme.control.labelGap})`};

    @media (max-width: ${({ theme }) => theme.breakpoints.laptop}) {
        flex-direction: column;
        width: 100%;
        padding-top: 0;
    }
`;

enum DeployPageMods {
    LITE = "lite",
    PRO = "pro",
}

const DEFAULT_PHLO_LIMIT = "20000000";
const PHLO_TERMS_LOADING_MESSAGE = "Reading the validator minimum.";
const PHLO_TERMS_UNAVAILABLE_ERROR =
    "Failed to load the validator phlo terms for the selected network.";

interface IProPhloPrice {
    phloTermsRevision: number;
    value: string;
}

const deployPageModsOptions: ISelectOption[] = [
    {
        id: DeployPageMods.LITE,
        value: DeployPageMods.LITE,
        label: "Lite mode",
    },
    {
        id: DeployPageMods.PRO,
        value: DeployPageMods.PRO,
        label: "Pro mode",
    },
];

type TDeployModeWidget = React.FC<{
    phloLimit: string;
    phloPrice: string;
    isActive?: boolean;
    children: React.ReactNode;
}> & {
    Actions: React.FC;
    Board: React.FC;
};

const deployWidgetsByMode: Record<DeployPageMods, TDeployModeWidget> = {
    [DeployPageMods.LITE]: DeployLiteModeWidget,
    [DeployPageMods.PRO]: DeployProModeWidget,
};

export const Deploy: React.FC = () => {
    const navigate = useNavigate();
    const selectedAccountId = useSelector(selectSelectedAccountId);
    const selectedAccount = useSelector((state: RootState) =>
        selectedAccountId ? selectAccountById(state, selectedAccountId) : null,
    );
    const isChainOperationPending = useSelector(selectIsNetworkOperationPending);
    const { nodeApiProfile } = useSelector(selectSelectedNetwork);
    const phloTermsRevision = useSelector(selectPhloTermsRevision);
    const {
        currentData: phloTerms,
        isError: isPhloTermsError,
        isFetching: isPhloTermsFetching,
        refetch: refetchPhloTerms,
    } = useGetPhloTermsQuery(phloTermsRevision);
    const { isTablet } = useScreen();

    const [selectedMode, setSelectedMode] = useState<DeployPageMods>(
        DeployPageMods.LITE,
    );
    const [hasOpenedPro, setHasOpenedPro] = useState(false);
    const [phloLimit, setPhloLimit] = useState(DEFAULT_PHLO_LIMIT);
    const [proPhloPrice, setProPhloPrice] = useState<IProPhloPrice | null>(
        null,
    );
    const modeFocusPendingRef = useRef(false);

    useLayoutEffect(() => {
        if (!modeFocusPendingRef.current) return;
        modeFocusPendingRef.current = false;
        document.getElementById(`deploy-mode-selector-${selectedMode}-button`)?.focus();
    }, [selectedMode]);

    const minPhloPrice: string =
        phloTerms && !isPhloTermsError ? phloTerms.minPhloPrice : "";
    const proModePhloPrice: string =
        proPhloPrice?.phloTermsRevision === phloTermsRevision
            ? proPhloPrice.value
            : minPhloPrice;
    const phloTermsMessage: string = isPhloTermsError
        ? PHLO_TERMS_UNAVAILABLE_ERROR
        : PHLO_TERMS_LOADING_MESSAGE;

    const phloLimitError: string | undefined =
        phloTerms && !isPhloTermsError
            ? getPhloLimitError(phloLimit, phloTerms, nodeApiProfile)
            : undefined;

    const getModePhloPrice = (mode: string): string =>
        mode === DeployPageMods.PRO ? proModePhloPrice : minPhloPrice;

    const getPhloPriceFieldError = (
        modePhloPrice: string,
    ): string | undefined => {
        if (isPhloTermsError) {
            return PHLO_TERMS_UNAVAILABLE_ERROR;
        }

        if (!phloTerms) return undefined;

        return phloLimitError
            ? getPhloPriceError(modePhloPrice, phloTerms, nodeApiProfile)
            : getPhloSettingsError(
                  phloLimit,
                  modePhloPrice,
                  phloTerms,
                  nodeApiProfile,
              );
    };

    const changeMode = (mode: string): void => {
        if (isChainOperationPending || mode === selectedMode) return;
        modeFocusPendingRef.current = true;
        if (mode === DeployPageMods.PRO) setHasOpenedPro(true);
        setSelectedMode(mode as DeployPageMods);
    };

    if (!selectedAccount) {
        return (
            <DeployContainer>
                <Card>
                    <CardContent>
                        <p>Please select an account first.</p>
                        <Button onClick={() => navigate("/accounts")}>
                            Select Account
                        </Button>
                    </CardContent>
                </Card>
            </DeployContainer>
        );
    }

    return (
        <DeployContainer className="deploy-container">
            {Object.entries(deployWidgetsByMode)
                .filter(([mode]) => mode === DeployPageMods.LITE || hasOpenedPro)
                .map(([mode, ModeWidget]) => (
                    <ModePanel
                        key={mode}
                        $active={selectedMode === mode}
                        aria-hidden={selectedMode !== mode}
                    >
                        <ModeWidget
                            phloLimit={phloLimit}
                            phloPrice={getModePhloPrice(mode)}
                            isActive={selectedMode === mode}
                        >
                            <Card>
                                <CardHeader>
                                    <CardTitle>Deploy Rholang Contract</CardTitle>
                                </CardHeader>
                                <CardContent>
                                    <DeployHeader>
                                        <FormRow>
                                            <FormGroup>
                                                <Label id={`deploy-mode-selector-label-${mode}`}>
                                                    Mode
                                                </Label>
                                                <Select
                                                    id={`deploy-mode-selector-${mode}`}
                                                    aria-labelledby={`deploy-mode-selector-label-${mode}`}
                                                    value={selectedMode}
                                                    onChange={changeMode}
                                                    disabled={isChainOperationPending}
                                                    placeholder="Select mode"
                                                    options={deployPageModsOptions}
                                                />
                                            </FormGroup>
                                            <Input
                                                id={mode === DeployPageMods.LITE ? "deploy-phlo-limit-input" : "deploy-phlo-limit-input-pro"}
                                                className="deploy-phlo-limit-input text-3"
                                                wrapperStyle={{ marginBottom: 0, minWidth: "200px" }}
                                                label="Phlo Limit"
                                                value={formatGroupedInteger(phloLimit)}
                                                error={phloLimitError}
                                                fullWidth={isTablet}
                                                onChange={(event) =>
                                                    setPhloLimit(stripIntegerGrouping(event.target.value))
                                                }
                                                type="text"
                                                inputMode="numeric"
                                                autoComplete="off"
                                            />
                                            <Input
                                                id={mode === DeployPageMods.LITE ? "deploy-phlo-price-input" : "deploy-phlo-price-input-pro"}
                                                className="deploy-phlo-price-input text-3"
                                                wrapperStyle={{ marginBottom: 0, minWidth: "200px" }}
                                                label="Phlo Price"
                                                value={formatGroupedInteger(getModePhloPrice(mode))}
                                                error={getPhloPriceFieldError(
                                                    getModePhloPrice(mode),
                                                )}
                                                helperText={
                                                    minPhloPrice
                                                        ? `Validator minimum: ${formatGroupedInteger(minPhloPrice)}`
                                                        : phloTermsMessage
                                                }
                                                fullWidth={isTablet}
                                                type="text"
                                                inputMode="numeric"
                                                readOnly={
                                                    mode === DeployPageMods.LITE
                                                }
                                                disabled={
                                                    !minPhloPrice ||
                                                    isChainOperationPending
                                                }
                                                onChange={(event) =>
                                                    setProPhloPrice({
                                                        phloTermsRevision,
                                                        value: stripIntegerGrouping(event.target.value),
                                                    })
                                                }
                                            />
                                        </FormRow>
                                        <DeployHeaderActions>
                                            {isPhloTermsError && (
                                                <Button
                                                    variant="secondary"
                                                    disabled={isPhloTermsFetching}
                                                    onClick={() => void refetchPhloTerms()}
                                                >
                                                    Retry loading phlo terms
                                                </Button>
                                            )}
                                            <ModeWidget.Actions />
                                        </DeployHeaderActions>
                                    </DeployHeader>
                                    <ModeWidget.Board />
                                </CardContent>
                            </Card>
                        </ModeWidget>
                    </ModePanel>
                ))}
        </DeployContainer>
    );
};

import React from "react";
import styled from "styled-components";
import { ExternalIcon } from "components/Icons";
import { useNavigate, useLocation } from "react-router-dom";
import { useSelector } from "react-redux";
import { VisuallyHidden } from "components/Foundation";
import { NetworkSelector } from "components/NetworkSelector";
import { selectIsNetworkOperationPending } from "store/NetworkActivity";
import { selectNetworkExternalLinks } from "store/WalletsStore";

const DesktopNavStyled = styled.nav`
    height: ${({ theme }) => theme.layout.navigationHeight};
    align-items: center;
    background: ${({ theme }) => theme.surface};
    border-bottom: 1px solid ${({ theme }) => theme.border};
    padding: 0 ${({ theme }) => theme.layout.gutterMobile};
    display: flex;
    gap: ${({ theme }) => theme.spacing["3xl"]};
    overflow-x: auto;

    @media (min-width: calc(${({ theme }) => theme.breakpoints.mobile} + 1px)) {
        padding: 0 ${({ theme }) => theme.layout.gutterDesktop};
    }

    &::-webkit-scrollbar {
        height: 3px;
    }

    &::-webkit-scrollbar-track {
        background: ${({ theme }) => theme.surface};
    }

    &::-webkit-scrollbar-thumb {
        background: ${({ theme }) => theme.border};
        border-radius: 3px;
    }
`;

const NavLinks = styled.nav`
    display: flex;
    align-items: center;
    gap: ${({ theme }) => theme.spacing.xl};

    @media (max-width: ${({ theme }) => theme.breakpoints.navigation}) {
        display: none;
    }
`;

const NavLink = styled.button<{ $active: boolean }>`
    display: flex;
    align-items: center;
    gap: 5px;
    height: 100%;
    padding: 8px 0;
    background: none;
    border: none;
    border-bottom: 3px solid
        ${({ $active, theme }) => ($active ? theme.primary : "transparent")};
    color: ${({ $active, theme }) =>
        $active ? theme.primary : theme.text.secondary};
    font-weight: ${({ $active }) => ($active ? "600" : "400")};
    cursor: pointer;
    transition:
        color ${({ theme }) => theme.motion.normal}
            ${({ theme }) => theme.motion.easing},
        border-color ${({ theme }) => theme.motion.normal}
            ${({ theme }) => theme.motion.easing};
    white-space: nowrap;
    font-size: ${({ theme }) => theme.typography.size.sm};

    &:hover {
        color: ${({ theme }) => theme.primary};
    }

    &:disabled {
        cursor: not-allowed;
        opacity: 0.4;
    }

    &:focus-visible {
        outline: none;
        box-shadow: inset 0 0 0 2px ${({ theme }) => theme.focusRing};
        border-radius: ${({ theme }) => theme.radii.xs};
    }
`;

const ExternalNavLink = styled(NavLink)`
    color: ${({ theme }) => theme.text.primary};
`;

const Delimiter = styled.div`
    display: flex;
    align-items: center;
`;

const RightSection = styled.div`
    margin-left: auto;
    display: flex;
    align-items: center;

    @media (max-width: 705px) {
        margin: 0 auto;
    }
`;

const NetworkStatusBar = styled.div`
    display: flex;
    align-items: center;
    gap: ${({ theme }) => theme.spacing.md};
`;

const NetworkInfo = styled.div`
    display: flex;
    align-items: center;
    gap: ${({ theme }) => theme.spacing.xl};
    font-size: ${({ theme }) => theme.typography.size.sm};
    color: ${({ theme }) => theme.text.secondary};
`;

const LastUpdated = styled.span`
    font-size: ${({ theme }) => theme.typography.size.sm};
    text-wrap: nowrap;
`;

const statusLabels = {
    checking: "Checking...",
    connected: "Connected",
    limited: "Rate limited",
    disconnected: "Disconnected",
};

const StatusDot = styled.div<{ $status: keyof typeof statusLabels }>`
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;

    background: ${({ $status, theme }) =>
        $status === "connected" ? theme.success : $status === "disconnected" ? theme.danger : theme.warning};
`;

const DelimiterIcon = () => (
    <Delimiter>
        <svg
            width="1"
            height="24"
            viewBox="0 0 1 24"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
        >
            <line
                x1="0.5"
                y1="24"
                x2="0.500001"
                y2="-2.18557e-08"
                stroke="currentcolor"
            />
        </svg>
    </Delimiter>
);

const formatRelativeTime = (date: Date) => {
    const seconds = Math.floor((new Date().getTime() - date.getTime()) / 1000);

    if (seconds < 60) return "just now";
    if (seconds < 3600) return `${Math.floor(seconds / 60)} minutes ago`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)} hours ago`;

    return `${Math.floor(seconds / 86400)} days ago`;
};

const openExternalLink = (url: string) => {
    window.open(url, "_blank", "noopener,noreferrer");
};

interface NavItem {
    path: string;
    label: string;
}

interface DesktopNavComponentProps {
    navItems: NavItem[];
    networkStatus: keyof typeof statusLabels;
    lastRefresh?: number;
}

export const DesktopNavComponent: React.FC<DesktopNavComponentProps> = ({
    navItems,
    networkStatus,
    lastRefresh,
}) => {
    const navigate = useNavigate();
    const location = useLocation();
    const externalLinks = useSelector(selectNetworkExternalLinks);
    const isNetworkOperationPending = useSelector(
        selectIsNetworkOperationPending,
    );

    return (
        <DesktopNavStyled aria-label="Secondary navigation">
            <NavLinks aria-label="Primary">
                {navItems.map((item) => (
                    <NavLink
                        className="text-1"
                        key={item.path}
                        type="button"
                        $active={location.pathname === item.path}
                        aria-current={
                            location.pathname === item.path ? "page" : undefined
                        }
                        onClick={() => navigate(item.path)}
                        disabled={isNetworkOperationPending}
                    >
                        {item.label}
                    </NavLink>
                ))}

                {externalLinks.length > 0 && <DelimiterIcon />}

                {externalLinks.map((item) => (
                    <ExternalNavLink
                        $active={false}
                        key={item.label}
                        type="button"
                        className="text-1"
                        aria-label={`${item.label} (opens in a new tab)`}
                        onClick={() => openExternalLink(item.path)}
                    >
                        {item.label}
                        <ExternalIcon />
                    </ExternalNavLink>
                ))}
            </NavLinks>

            <RightSection>
                <StatusDot $status={networkStatus} />
                <VisuallyHidden id="header-network-selector-label">
                    Network
                </VisuallyHidden>
                <NetworkSelector
                    id="header-network-selector"
                    aria-labelledby="header-network-selector-label"
                    style={{
                        width: "200px",
                        minWidth: "200px",
                    }}
                />
                <NetworkStatusBar id="dashboard-network-status-bar">
                    <NetworkInfo id="dashboard-network-info">
                        <DelimiterIcon />

                        <span>{statusLabels[networkStatus]}</span>
                        {lastRefresh !== undefined && <>
                            <DelimiterIcon />
                            <LastUpdated>
                                Updated {networkStatus === "limited"
                                    ? new Date(lastRefresh).toLocaleTimeString()
                                    : formatRelativeTime(new Date(lastRefresh))}
                            </LastUpdated>
                        </>}
                    </NetworkInfo>
                </NetworkStatusBar>
            </RightSection>
        </DesktopNavStyled>
    );
};

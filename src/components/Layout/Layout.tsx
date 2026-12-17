import { useGetObserverStatusQuery } from "store/WalletsStore/api";
import React, { useCallback, useState } from "react";
import styled, { useTheme } from "styled-components";
import { useSelector } from "react-redux";
import { useLocation } from "react-router-dom";
import { RootState } from "store";
import { HeaderBar } from "./HeaderBar";
import { DesktopNavComponent } from "./DesktopNavComponent";
import { MobileNavDrawerComponent } from "./MobileNavDrawerComponent";
import { getNavItems } from "./navItems";
import { useMediaQuery } from "hooks";
import { selectAccounts, selectSelectedNetworkRevision } from "store/WalletsStore";

const Container = styled.div`
    min-height: 100vh;
    display: flex;
    flex-direction: column;
`;

const Main = styled.main<{ $fullWidth?: boolean }>`
    flex: 1;
    padding: ${({ theme }) => theme.layout.gutterMobile};
    max-width: ${({ $fullWidth, theme }) =>
        $fullWidth ? "none" : theme.layout.contentWide};
    margin: 0 auto;
    width: 100%;

    @media (min-width: calc(${({ theme }) => theme.breakpoints.mobile} + 1px)) {
        padding: ${({ theme }) => theme.layout.gutterDesktop};
    }
`;

interface LayoutProps {
    children: React.ReactNode;
}

export const Layout: React.FC<LayoutProps> = ({ children }) => {
    const location = useLocation();
    const theme = useTheme();
    const observerUrl = useSelector(
        (state: RootState) => state.walletsStore.selectedNetwork.observerUrl,
    );
    const networkRevision = useSelector(selectSelectedNetworkRevision);
    const hasAccounts = useSelector(
        (state: RootState) => selectAccounts(state).length > 0,
    );
    const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

    const status = useGetObserverStatusQuery({ observerUrl, networkRevision });
    const networkStatus = status.currentData === undefined || status.isFetching
        ? "checking"
        : status.currentData ? "connected" : "disconnected";
    const lastRefresh = new Date(status.fulfilledTimeStamp ?? Date.now());

    const openMobileMenu = useCallback(() => setMobileMenuOpen(true), []);
    const closeMobileMenu = useCallback(() => setMobileMenuOpen(false), []);

    const isNavCollapsed = useMediaQuery(
        `(max-width: ${theme.breakpoints.navigation})`,
    );
    const isMobileMenuVisible = mobileMenuOpen && isNavCollapsed;
    const navItems = getNavItems(hasAccounts);

    return (
        <Container>
            <HeaderBar
                isMobileMenuOpen={isMobileMenuVisible}
                onMobileMenuToggle={openMobileMenu}
            />

            <DesktopNavComponent
                navItems={navItems}
                networkStatus={networkStatus}
                lastRefresh={lastRefresh}
            />

            <MobileNavDrawerComponent
                isOpen={isMobileMenuVisible}
                navItems={navItems}
                onClose={closeMobileMenu}
            />

            <Main $fullWidth={location.pathname === "/deploy"}>{children}</Main>
        </Container>
    );
};

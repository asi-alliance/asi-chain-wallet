import { bridgeConfigured } from "bridge/routes";

export interface NavItem {
    path: string;
    label: string;
}

const ACCOUNTS_NAV_ITEM: NavItem = { path: "/accounts", label: "Accounts" };

/** Main nav items when the wallet has at least one account. `/keys` is intentionally omitted. */
const walletNavItems = (includeBridge: boolean): NavItem[] => [
    { path: "/", label: "Wallet" },
    { path: "/send", label: "Send" },
    ...(includeBridge ? [{ path: "/bridge", label: "Bridge" }] : []),
    { path: "/receive", label: "Receive" },
    ACCOUNTS_NAV_ITEM,
    { path: "/history", label: "Transactions" },
    { path: "/deploy", label: "Deploy" },
    { path: "/settings", label: "Network Settings" },
];

export const authenticatedNavItems: NavItem[] = walletNavItems(bridgeConfigured);

export const accountlessNavItems: NavItem[] = [ACCOUNTS_NAV_ITEM];

export const navItemsFor = (hasAccounts: boolean, bridgeEnabled: boolean = bridgeConfigured): NavItem[] =>
    hasAccounts ? walletNavItems(bridgeEnabled) : accountlessNavItems;

export const getNavItems = (hasAccounts: boolean): NavItem[] =>
    navItemsFor(hasAccounts);

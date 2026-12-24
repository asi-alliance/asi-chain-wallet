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

const accountlessNavItems = [ACCOUNTS_NAV_ITEM];
const withBridge = walletNavItems(true);
const withoutBridge = walletNavItems(false);

export const getNavItems = (hasAccounts: boolean, includeBridge = bridgeConfigured): NavItem[] => {
    if (!hasAccounts) return accountlessNavItems;
    return includeBridge ? withBridge : withoutBridge;
};

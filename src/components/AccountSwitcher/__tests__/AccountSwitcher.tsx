import { fireEvent, render, screen } from "@testing-library/react";
import { ThemeProvider } from "styled-components";
import { lightTheme } from "styles/theme";
import { AccountSwitcher } from "../AccountSwitcher";

jest.mock("components/AccountBalanceValue", () => ({
    AccountBalanceValue: () => null,
}));

const accounts = [
    { id: "account-1", name: "Alice", address: "1111111111111111" },
    { id: "account-2", name: "Bob", address: "2222222222222222" },
];

const renderSwitcher = (
    onSelect: (accountId: string) => void = jest.fn(),
): ReturnType<typeof render> =>
    render(
        <ThemeProvider theme={lightTheme}>
            <AccountSwitcher
                accounts={accounts}
                selectedId="account-1"
                onSelect={onSelect}
            />
        </ThemeProvider>,
    );

describe("AccountSwitcher current account reselection", () => {
    it("does not call onSelect when the current account is picked again", () => {
        const onSelect = jest.fn();
        renderSwitcher(onSelect);

        fireEvent.click(screen.getByRole("button", { name: /Alice/ }));
        const aliceButtons = screen.getAllByRole("button", { name: /Alice/ });
        fireEvent.click(aliceButtons[aliceButtons.length - 1]);

        expect(onSelect).not.toHaveBeenCalled();
        expect(screen.queryByRole("button", { name: /Bob/ })).not.toBeInTheDocument();
    });

    it("still calls onSelect for another account", () => {
        const onSelect = jest.fn();
        renderSwitcher(onSelect);

        fireEvent.click(screen.getByRole("button", { name: /Alice/ }));
        fireEvent.click(screen.getByRole("button", { name: /Bob/ }));

        expect(onSelect).toHaveBeenCalledTimes(1);
        expect(onSelect).toHaveBeenCalledWith("account-2");
    });
});

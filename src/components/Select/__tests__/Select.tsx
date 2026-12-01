import { fireEvent, render, screen } from "@testing-library/react";
import { ThemeProvider } from "styled-components";
import { lightTheme } from "styles/theme";
import { Select } from "../Select";

// Select only needs the dropdown hook and the error slot; the real modules
// pull the whole hooks barrel and the SDK ESM build into Jest.
jest.mock("components/Input/Input", () => ({
    ErrorMessage: () => null,
}));

jest.mock("hooks", () => ({
    useDropdownPosition: jest.requireActual("hooks/useDropdownPosition")
        .useDropdownPosition,
}));

const options = [
    { id: "lite", value: "lite", label: "Lite mode" },
    { id: "pro", value: "pro", label: "Pro mode" },
];

const renderSelect = (
    value: string,
    onChange: (next: string) => void = jest.fn(),
): ReturnType<typeof render> =>
    render(
        <ThemeProvider theme={lightTheme}>
            <Select
                value={value}
                options={options}
                onChange={onChange}
                aria-label="Mode"
            />
        </ThemeProvider>,
    );

describe("Select current value reselection", () => {
    it("does not call onChange when the current option is picked again", () => {
        const onChange = jest.fn();
        renderSelect("lite", onChange);

        fireEvent.click(screen.getByRole("combobox"));
        fireEvent.click(screen.getByRole("option", { name: "Lite mode" }));

        expect(onChange).not.toHaveBeenCalled();
        expect(screen.queryByRole("option")).not.toBeInTheDocument();
    });

    it("still calls onChange for another option", () => {
        const onChange = jest.fn();
        renderSelect("lite", onChange);

        fireEvent.click(screen.getByRole("combobox"));
        fireEvent.click(screen.getByRole("option", { name: "Pro mode" }));

        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenCalledWith("pro");
    });

    it("does not call onChange for a re-picked option after a change", () => {
        const onChange = jest.fn();
        const { rerender } = renderSelect("lite", onChange);

        fireEvent.click(screen.getByRole("combobox"));
        fireEvent.click(screen.getByRole("option", { name: "Pro mode" }));
        rerender(
            <ThemeProvider theme={lightTheme}>
                <Select
                    value="pro"
                    options={options}
                    onChange={onChange}
                    aria-label="Mode"
                />
            </ThemeProvider>,
        );

        fireEvent.click(screen.getByRole("combobox"));
        fireEvent.click(screen.getByRole("option", { name: "Pro mode" }));

        expect(onChange).toHaveBeenCalledTimes(1);
    });
});

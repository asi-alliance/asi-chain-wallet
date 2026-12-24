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

    it("closes and returns focus without firing onChange on keyboard reselection", () => {
        const onChange = jest.fn();
        renderSelect("lite", onChange);
        const trigger = screen.getByRole("combobox");

        fireEvent.keyDown(trigger, { key: "Enter" });
        expect(trigger).toHaveAttribute("aria-expanded", "true");
        fireEvent.keyDown(trigger, { key: "Enter" });

        expect(onChange).not.toHaveBeenCalled();
        expect(trigger).toHaveAttribute("aria-expanded", "false");
        expect(trigger).toHaveFocus();
    });

    it("also ignores an unchanged value from the native form control", () => {
        const onChange = jest.fn();
        const { container } = render(
            <ThemeProvider theme={lightTheme}>
                <Select name="mode" value="lite" options={options} onChange={onChange} />
            </ThemeProvider>,
        );
        const control = container.querySelector("select")!;

        fireEvent.change(control, { target: { value: "lite" } });
        expect(onChange).not.toHaveBeenCalled();
        fireEvent.change(control, { target: { value: "pro" } });
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenCalledWith("pro");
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

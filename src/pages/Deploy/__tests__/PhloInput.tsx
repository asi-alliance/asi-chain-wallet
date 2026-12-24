import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StyleSheetManager, ThemeProvider } from "styled-components";
import { lightTheme } from "styles/theme";
import { parseGroupedInteger } from "utils/formatNumbers";
import { PhloInput } from "../PhloInput";

jest.mock("components/CopyButton", () => () => null);

function PhloField({ initialValue }: { initialValue: string }) {
    const [value, setValue] = useState(initialValue);
    // Keep the shared input's focus styles out of jsdom's selector engine.
    const [styleTarget] = useState(() => document.createElement("div"));
    const digits = parseGroupedInteger(value);

    return (
        <StyleSheetManager target={styleTarget} disableCSSOMInjection>
            <ThemeProvider theme={lightTheme}>
                <PhloInput
                    label="Phlo Limit"
                    value={value}
                    onValueChange={setValue}
                    error={digits === null ? "Invalid integer" : undefined}
                />
                <output>{digits}</output>
            </ThemeProvider>
        </StyleSheetManager>
    );
}

it("keeps typed separators while editing and formats the amount on blur", async () => {
    const user = userEvent.setup();
    render(<PhloField initialValue="" />);
    const field = screen.getByRole("textbox", { name: "Phlo Limit" });

    await user.type(field, "12 345 678");
    expect(field).toHaveValue("12 345 678");
    expect(screen.getByRole("status")).toHaveTextContent("12345678");

    await user.tab();
    expect(field).toHaveValue("12,345,678");
    await user.tab();
    expect(field).toHaveFocus();
    expect(field).toHaveValue("12345678");
});

it("keeps partial paste and subsequent edits in sync with the parsed amount", async () => {
    const user = userEvent.setup();
    render(<PhloField initialValue="20000000" />);
    const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Phlo Limit" });
    expect(field).toHaveValue("20,000,000");

    await user.click(field);
    field.setSelectionRange(1, 2);
    await user.paste("5");
    expect(field).toHaveValue("25000000");
    expect(screen.getByRole("status")).toHaveTextContent("25000000");

    field.setSelectionRange(1, 2);
    await user.keyboard("0");
    expect(field).toHaveValue("20000000");
    expect(screen.getByRole("status")).toHaveTextContent("20000000");

    await user.tab();
    expect(field).toHaveValue("20,000,000");
});

it.each(["20\n123", "20\r\n123"])(
    "rejects a paste containing two lines (%j)",
    async (clipboardText) => {
        const user = userEvent.setup();
        render(<PhloField initialValue="20000000" />);
        const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Phlo Limit" });

        await user.click(field);
        field.select();
        await user.paste(clipboardText);

        expect(field).toHaveValue("20000000");
        expect(screen.getByRole("status")).toHaveTextContent("20000000");
    },
);

it("blocks a multiline drop and allows a single line ending in a newline", () => {
    render(<PhloField initialValue="20000000" />);
    const field = screen.getByRole("textbox", { name: "Phlo Limit" });
    const drop = (text: string) =>
        fireEvent.drop(field, { dataTransfer: { getData: () => text } });

    expect(drop("20\n123")).toBe(false);
    expect(drop("20 123\n")).toBe(true);
});

it.each([
    [1, "250000000"],
    [4, "200500000"],
])("keeps the cursor at the clicked digit when focusing at offset %s", async (offset, expected) => {
    const user = userEvent.setup();
    render(<PhloField initialValue="20000000" />);
    const field = screen.getByRole("textbox", { name: "Phlo Limit" });

    await user.pointer({ keys: "[MouseLeft]", target: field, offset });
    await user.keyboard("5");

    expect(field).toHaveValue(expected);
    expect(screen.getByRole("status")).toHaveTextContent(expected);
});

it("shows a validation error during editing and preserves invalid input on blur", async () => {
    const user = userEvent.setup();
    render(<PhloField initialValue="" />);
    const field = screen.getByRole("textbox", { name: "Phlo Limit" });

    await user.type(field, "1.5");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("Invalid integer");

    await user.tab();
    expect(field).toHaveValue("1.5");
    expect(field).toHaveAttribute("aria-invalid", "true");
});

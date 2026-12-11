import { ClipboardEvent, DragEvent, useLayoutEffect, useRef, useState } from "react";
import { Input, InputProps } from "components/Input/Input";
import { formatGroupedInteger, parseGroupedInteger } from "utils/formatNumbers";

interface PhloInputProps extends Omit<
    InputProps,
    "value" | "onChange" | "onFocus" | "onBlur" | "onPaste" | "onDrop"
> {
    value: string;
    onValueChange: (value: string) => void;
}

const preventMultilineTransfer = (
    event: ClipboardEvent<HTMLInputElement> | DragEvent<HTMLInputElement>,
): void => {
    const data = "clipboardData" in event ? event.clipboardData : event.dataTransfer;
    // A one-line control can join lines before onChange can validate the original text.
    if (/[\r\n\u2028\u2029]/.test(data.getData("text/plain").trim())) {
        event.preventDefault();
    }
};

export function PhloInput({
    value,
    onValueChange,
    readOnly,
    disabled,
    ...props
}: PhloInputProps) {
    const [isFocused, setIsFocused] = useState(false);
    const isEditing = isFocused && !readOnly && !disabled;
    const restoreSelection = useRef<(() => void) | null>(null);

    useLayoutEffect(() => {
        restoreSelection.current?.();
        restoreSelection.current = null;
    }, [isEditing]);

    return (
        <Input
            {...props}
            type="text"
            inputMode="numeric"
            value={isEditing ? value : formatGroupedInteger(value)}
            readOnly={readOnly}
            disabled={disabled}
            onFocus={({ currentTarget: input }) => {
                const { value: displayed, selectionStart, selectionEnd, selectionDirection } = input;
                if (
                    !readOnly &&
                    !disabled &&
                    displayed !== value &&
                    selectionStart !== null &&
                    selectionEnd !== null
                ) {
                    // React replaces the grouped text on focus. Keep both selection
                    // boundaries at the same digits when the commas disappear.
                    const start = displayed.slice(0, selectionStart).replace(/,/g, "").length;
                    const end = displayed.slice(0, selectionEnd).replace(/,/g, "").length;
                    restoreSelection.current = () => {
                        input.setSelectionRange(start, end, selectionDirection ?? undefined);
                    };
                }
                setIsFocused(true);
            }}
            onPaste={preventMultilineTransfer}
            onDrop={preventMultilineTransfer}
            onChange={(event) => onValueChange(event.currentTarget.value)}
            onBlur={() => {
                setIsFocused(false);
                if (!isEditing) return;

                const digits = parseGroupedInteger(value);
                if (digits !== null && digits !== value) onValueChange(digits);
            }}
        />
    );
}

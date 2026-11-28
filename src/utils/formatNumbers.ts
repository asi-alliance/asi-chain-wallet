const DIGIT_GROUP_SIZE = 3;
const GROUP_SEPARATOR = ",";
const LEADING_ZEROS = /^0+(?=\d)/;

export const stripIntegerGrouping = (value: string): string =>
    value.replace(/\D/g, "");

export const formatGroupedInteger = (value: string | number): string => {
    const digits = stripIntegerGrouping(String(value)).replace(
        LEADING_ZEROS,
        "",
    );

    if (!digits) {
        return "";
    }

    return digits.replace(
        new RegExp(`\\B(?=(\\d{${DIGIT_GROUP_SIZE}})+(?!\\d))`, "g"),
        GROUP_SEPARATOR,
    );
};

const DIGIT_GROUP_SIZE = 3;
const GROUP_SEPARATOR = ",";
const LEADING_ZEROS = /^0+(?=\d)/;
// Grouped integers start with a nonzero group, so "0,125" cannot become 125.
const GROUPED_INTEGER =
    /^(?:\d+|0*[1-9]\d{0,2}(?:(?:,\d{3})+|(?:[ \u00a0\u202f]\d{3})+))$/;

export const parseGroupedInteger = (value: string): string | null => {
    const text = value.trim();
    if (text && !GROUPED_INTEGER.test(text)) return null;

    return text.replace(/\D/g, "").replace(LEADING_ZEROS, "");
};

export const formatGroupedInteger = (value: string | number): string => {
    const text = String(value);
    const digits = parseGroupedInteger(text);

    if (digits === null) return text;

    if (digits.length <= DIGIT_GROUP_SIZE) return digits;

    const firstGroupSize = digits.length % DIGIT_GROUP_SIZE || DIGIT_GROUP_SIZE;
    const groups = [digits.slice(0, firstGroupSize)];
    for (let offset = firstGroupSize; offset < digits.length; offset += DIGIT_GROUP_SIZE) {
        groups.push(digits.slice(offset, offset + DIGIT_GROUP_SIZE));
    }

    return groups.join(GROUP_SEPARATOR);
};

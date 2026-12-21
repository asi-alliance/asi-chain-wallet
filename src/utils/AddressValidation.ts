import { utils } from 'ethers';

const ASI_ADDRESS_PREFIX: string = "1111";
const ETH_ADDRESS_START_STRING: string = "0x";
const ADDRESS_MINIMUM_LENGTH: number = 52;
const ADDRESS_MAXIMUM_LENGTH: number = 57;

export interface IInputWithValidation {
    isValid: boolean;
    validationMessages: string[];
}

const validateAsiAddress = (
    value: string
): IInputWithValidation => {
    const currentValue = value.trim();
    const validationMessages: string[] = [];

    if (!currentValue?.length) {
        return { validationMessages, isValid: false };
    }

    if (!currentValue.startsWith(ASI_ADDRESS_PREFIX)) {
        validationMessages.push(
            `Your input must start with ${ASI_ADDRESS_PREFIX}`
        );
    }

    if (currentValue.length < ADDRESS_MINIMUM_LENGTH) {
        validationMessages.push(
            `Length must be at least ${ADDRESS_MINIMUM_LENGTH} chars`
        );
    }

    if (currentValue.length > ADDRESS_MAXIMUM_LENGTH) {
        validationMessages.push(
            `Length must be less than ${ADDRESS_MAXIMUM_LENGTH + 1} chars`
        );
    }

    try {
        utils.base58.decode(currentValue);
    } catch(err) {
        validationMessages.push(`Only Base58 symbols allowed`);
    }

    return { validationMessages, isValid: !!value.length && !validationMessages?.length };
};

const validateEthAddress = (value: string): IInputWithValidation => {
    const validationMessages: string[] = [];
    const trimmedValue = value.trim();
    if (!trimmedValue) {
        return { isValid: false, validationMessages: ['Address is required'] };
    }
    // Use ethers.js built-in validation
    if (!utils.isAddress(trimmedValue)) {
        validationMessages.push('Invalid Ethereum address format');
    }

    return {
        isValid: validationMessages.length === 0,
        validationMessages
    };
}

const addressValidation = (value: string): IInputWithValidation => {
    const trimmedValue = value.trim();

    if (!trimmedValue) {
        return { isValid: false, validationMessages: ['Address is required'] };
    }

    if (trimmedValue.startsWith(ASI_ADDRESS_PREFIX)) {
        return validateAsiAddress(trimmedValue);
    } else if (trimmedValue.startsWith(ETH_ADDRESS_START_STRING)) {
        return validateEthAddress(trimmedValue);
    }

    const ethResult = validateEthAddress(trimmedValue);
    if (ethResult.isValid) {
        return ethResult;
    }

    return {
        isValid: false,
        validationMessages: [
            `ASI Chain addresses start with "${ASI_ADDRESS_PREFIX}".`
        ]
    };
}

export default addressValidation;

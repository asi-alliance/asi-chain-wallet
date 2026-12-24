import { walletEnv } from "config/walletEnv";
const endpoints = {
    FEEDBACK: walletEnv.REACT_APP_FEEDBACK_FORM_URL ?? "",
};

const FEEDBACK_FORM_SOURCE = "ASI_CHAIN_WALLET";
const SUCCESS_SCREEN_TIMEOUT = 5000;

export {
    endpoints,
    FEEDBACK_FORM_SOURCE,
    SUCCESS_SCREEN_TIMEOUT,
};

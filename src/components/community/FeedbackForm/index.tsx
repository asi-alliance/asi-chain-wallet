import DropdownList, { OptionType } from "../DropdownList";
import FeedbackFormTriggerIcon from "../assets/asi-feedback-logo.png";
import { useState, ReactElement, ChangeEvent, Fragment } from "react";
import { Button } from "components/Button";
import styled from "styled-components";
import {
    endpoints,
    FEEDBACK_FORM_SOURCE,
    SUCCESS_SCREEN_TIMEOUT,
} from "./meta";
import "./style.css";
import { CaptchaCancelledError, getCaptchaFetch } from "utils/captchaFetch";

const FeedbackFormHolder = styled.div`
    --feedback-surface: ${({ theme }) => theme.surface};
    --feedback-border: ${({ theme }) => theme.border};
    --feedback-field-background: ${({ theme }) => theme.control.fieldBackground};
    --feedback-field-border: ${({ theme }) => theme.control.fieldBorder};
    --feedback-text: ${({ theme }) => theme.text.primary};
    --feedback-accent: ${({ theme }) => theme.primary};
    --feedback-hover: ${({ theme }) => theme.hoverSurface};
    --feedback-danger: ${({ theme }) => theme.dangerText};
    --feedback-success: ${({ theme }) => theme.success};
    --feedback-shadow: ${({ theme }) => theme.shadow};
`;

enum FeedbackCategory {
    QUESTION = "question",
    BUG = "bug",
    FEEDBACK = "feedback",
}

type TFormFields = {
    name: string;
    email: string;
    feedback: string;
    category: FeedbackCategory;
};

const EMAIL_VALIDATION_REGEX =
    /^(([^<>()[\]\\.,;:\s@"]+(\.[^<>()[\]\\.,;:\s@"]+)*)|(".+"))@((\[[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\])|(([a-zA-Z\-0-9]+\.)+[a-zA-Z]{2,}))$/;

const initialFormFields: TFormFields = {
    name: "",
    email: "",
    feedback: "",
    category: FeedbackCategory.QUESTION,
};

const FeedbackForm = (): ReactElement | null => {
    const [isRequestHandling, setIsRequestHandling] = useState(false);
    const [isRequestSent, setIsRequestSent] = useState(false);
    const [isRequestErrored, setIsRequestErrored] = useState(false);
    const [isFormDisplayed, setIsFormDisplayed] = useState(false);
    const [formFields, setFormFields] =
        useState<TFormFields>(initialFormFields);

    const configured = Boolean(endpoints.FEEDBACK);
    const captchaFetch = configured ? getCaptchaFetch() : fetch;

    const options: OptionType[] = [
        { value: FeedbackCategory.QUESTION, title: "Question" },
        { value: FeedbackCategory.BUG, title: "Bug" },
        { value: FeedbackCategory.FEEDBACK, title: "Feedback" },
    ];

    const isEmailValid = (value: string): boolean =>
        EMAIL_VALIDATION_REGEX.test(value);

    const isSubmitAvailable =
        !!formFields.name &&
        isEmailValid(formFields.email) &&
        !!formFields.feedback.trim() &&
        !!formFields.category;

    const toggleFormVisibility = () => {
        setIsFormDisplayed((prev) => !prev);
    };

    const handleInputChange = (
        event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
    ) => {
        const { name, value } = event.target;

        setFormFields((prev) => ({ ...prev, [name]: value }));
    };

    const selectCategory = (option: OptionType) => {
        setFormFields((prev) => ({
            ...prev,
            category: option.value as FeedbackCategory,
        }));
    };

    const showAlert = async () => {
        setIsRequestSent(true);

        await new Promise((resolve) =>
            setTimeout(resolve, SUCCESS_SCREEN_TIMEOUT)
        );

        setIsRequestSent(false);
    };

    const sendFeedback = async () => {
        if (isRequestHandling) {
            return;
        }

        try {
            setIsRequestHandling(true);
            setIsRequestErrored(false);

            const response = await captchaFetch(endpoints.FEEDBACK, {
                method: "POST",
                mode: "cors",
                headers: {
                    Accept: "application/json",
                    "Content-Type": "application/json;charset=UTF-8",
                },
                body: JSON.stringify({
                    source: FEEDBACK_FORM_SOURCE,
                    name: formFields.name,
                    address: "",
                    email: formFields.email,
                    phone_no: "",
                    message_type: formFields.category,
                    subject: "",
                    message: formFields.feedback,
                    attachment_details: {},
                }),
            });

            if (!response.ok) {
                throw new Error("Failed to send feedback");
            }

            const result = await response.json().catch((error: unknown) => {
                if (error instanceof SyntaxError) {
                    return null;
                }

                throw error;
            });

            if (result?.status === "failed") {
                throw new Error("Failed to send feedback");
            }

            setFormFields(initialFormFields);
            setIsFormDisplayed(false);

            await showAlert();
        } catch (error) {
            if (error instanceof CaptchaCancelledError) {
                return;
            }
            console.error("Error on feedback request:", error);

            setIsRequestErrored(true);
        } finally {
            setIsRequestHandling(false);
        }
    };

    if (!configured) {
        return null;
    }

    return (
        <Fragment>
            <div id="captchaContainer" />
            <FeedbackFormHolder className="feedback-form-holder">
                <div
                    className={`feedback-form ${!isFormDisplayed ? "hidden" : ""}`}
                >
                    <div className="form-header">
                        <h2>Feedback form</h2>
                        <button onClick={toggleFormVisibility} type="button">
                            <svg
                                xmlns="http://www.w3.org/2000/svg"
                                id="close-icon"
                                height="15px"
                                width="15px"
                                viewBox="0 0 20 20"
                            >
                                <line
                                    x1="0"
                                    y1="0"
                                    x2="20"
                                    y2="20"
                                    stroke="currentColor"
                                    strokeLinecap="round"
                                />
                                <line
                                    x1="0"
                                    y1="20"
                                    x2="20"
                                    y2="0"
                                    stroke="currentColor"
                                    strokeLinecap="round"
                                />
                            </svg>
                        </button>
                    </div>
                    <form>
                        <fieldset>
                            <div className="form-field">
                                <label htmlFor="category">Support category</label>
                                <DropdownList
                                    options={options}
                                    value={formFields.category}
                                    onSelect={selectCategory}
                                />
                            </div>
                            <div className="form-field">
                                <label htmlFor="name">Name</label>
                                <input
                                    id="name"
                                    name="name"
                                    value={formFields.name}
                                    onChange={handleInputChange}
                                    placeholder="Enter your name"
                                />
                            </div>
                            <div className="form-field">
                                <label htmlFor="email">Email</label>
                                <input
                                    id="email"
                                    name="email"
                                    value={formFields.email}
                                    onChange={handleInputChange}
                                    className={
                                        formFields.email &&
                                            !isEmailValid(formFields.email)
                                            ? "error-field"
                                            : ""
                                    }
                                    placeholder="Enter your email"
                                />
                            </div>
                            <div className="form-field">
                                <label htmlFor="feedback">Your text</label>
                                <textarea
                                    id="feedback"
                                    name="feedback"
                                    value={formFields.feedback}
                                    onChange={handleInputChange}
                                    placeholder="Enter your text"
                                />
                            </div>
                        </fieldset>
                        {isRequestErrored && (
                            <div className="error-alert" role="alert">
                                Something went wrong. Please try again.
                            </div>
                        )}
                        <Button
                            type="button"
                            fullWidth
                            loading={isRequestHandling}
                            disabled={!isSubmitAvailable}
                            onClick={sendFeedback}
                        >
                            Submit
                        </Button>
                    </form>
                </div>
                <div className={`ready-alert ${!isRequestSent ? "hidden" : ""}`}>
                    Thank you! Our technical support will get in touch with you
                    soon!
                </div>
                <div
                    className={`feedback-form-launcher ${isFormDisplayed ? "hidden" : ""
                        }`}
                >
                    <button onClick={toggleFormVisibility} type="button">
                        <img src={FeedbackFormTriggerIcon} alt="feedback" />
                    </button>
                </div>
            </FeedbackFormHolder>
        </Fragment>
    );
};

export default FeedbackForm;

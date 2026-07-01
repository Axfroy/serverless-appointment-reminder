import {
  trackContactClick,
  trackFormError,
  trackFormInteraction,
  trackFormSubmission,
  trackModalOpen,
} from '../utils/gtag';
import {
  getArgentinePhoneState,
  normalizeContactFormValues,
  normalizeSingleLineInput,
  sanitizeNameInput,
  validateContactFormValues,
} from '../utils/contact-form';
import { createModalController } from '../utils/modal';
import {
  CONTACT_FORM_FIELDS,
  type ContactFormErrorResponse,
  type ContactFormFieldErrors,
  type ContactFormRequestPayload,
} from '../utils/types';

type ElementConstructor<T extends Element> = abstract new (...args: never[]) => T;
type FieldControl = {
  input: HTMLInputElement | HTMLTextAreaElement;
  error: HTMLElement;
};
type TurnstileApi = {
  reset: (container?: string | HTMLElement) => void;
};
type ContactSectionWindow = Window &
  typeof globalThis & {
    __contactFormTeardown?: () => void;
    __contactFormPageLoadBound?: boolean;
    onContactTurnstileSuccess?: (token: string) => void;
    onContactTurnstileError?: (errorCode?: string) => void;
    onContactTurnstileExpired?: () => void;
    onContactTurnstileTimeout?: () => void;
    turnstile?: TurnstileApi;
  };

const appWindow = window as ContactSectionWindow;
const TURNSTILE_REQUIRED_ERROR = 'Completá la verificación de seguridad.';
const TURNSTILE_GENERIC_ERROR = 'La verificación de seguridad falló. Probá recargando la página o intentá nuevamente.';
const TURNSTILE_EXPIRED_ERROR = 'La verificación de seguridad venció. Completala otra vez para enviar el formulario.';
const TURNSTILE_TIMEOUT_ERROR = 'La verificación de seguridad tardó demasiado. Intentá nuevamente cuando estés listo.';
const turnstileMessages = new Set([
  TURNSTILE_REQUIRED_ERROR,
  TURNSTILE_GENERIC_ERROR,
  TURNSTILE_EXPIRED_ERROR,
  TURNSTILE_TIMEOUT_ERROR,
]);

const getRequiredElement = <T extends Element>(id: string, ctor: ElementConstructor<T>): T => {
  const element = document.getElementById(id);
  if (!(element instanceof ctor)) {
    throw new Error(`Expected #${id} to exist and be a ${ctor.name}.`);
  }

  return element;
};

const getRequiredInput = (id: string) => getRequiredElement(id, HTMLInputElement);
const getRequiredMessage = (id: string) => getRequiredElement(id, HTMLElement);

const fieldOrder = [
  CONTACT_FORM_FIELDS.tutorName,
  CONTACT_FORM_FIELDS.email,
  CONTACT_FORM_FIELDS.phone,
  CONTACT_FORM_FIELDS.childName,
  CONTACT_FORM_FIELDS.childAge,
  CONTACT_FORM_FIELDS.reason,
  CONTACT_FORM_FIELDS.consent,
] as const;

type ValidatedFieldName = (typeof fieldOrder)[number];

const ensureTurnstileApi = () => {
  if (!document.querySelector('.cf-turnstile')) return;
  if (document.querySelector('script[data-turnstile-loader="true"]')) return;

  const script = document.createElement('script');
  script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js';
  script.async = true;
  script.defer = true;
  script.dataset.turnstileLoader = 'true';
  document.head.appendChild(script);
};

const setupContactSection = () => {
  appWindow.__contactFormTeardown?.();
  delete appWindow.__contactFormTeardown;

  const form = document.getElementById('contactForm');
  if (!(form instanceof HTMLFormElement)) {
    return;
  }

  const controller = new AbortController();
  const { signal } = controller;

  const teardown = () => {
    controller.abort();
    delete appWindow.onContactTurnstileSuccess;
    delete appWindow.onContactTurnstileError;
    delete appWindow.onContactTurnstileExpired;
    delete appWindow.onContactTurnstileTimeout;
    if (appWindow.__contactFormTeardown === teardown) {
      delete appWindow.__contactFormTeardown;
    }
  };

  appWindow.__contactFormTeardown = teardown;

  document.addEventListener(
    'astro:before-swap',
    () => {
      teardown();
    },
    { once: true, signal },
  );

  const submitButton = getRequiredElement('contactSubmitBtn', HTMLButtonElement);
  const generalError = getRequiredMessage('contactFormError');
  const turnstileMode = form.dataset.turnstileMode ?? 'disabled';
  const turnstileDisabled = turnstileMode === 'disabled';
  const phoneShell = getRequiredMessage('phoneFieldShell');
  const privacyPolicyLink = getRequiredElement('privacyPolicyLink', HTMLAnchorElement);
  const successModalRoot = getRequiredMessage('contactSuccessModal');
  const successDialog = getRequiredMessage('contactSuccessDialog');
  const successCloseButton = getRequiredElement('contactSuccessCloseBtn', HTMLButtonElement);
  const privacyPolicyModalRoot = getRequiredMessage('privacyPolicyModal');
  const privacyPolicyDialog = getRequiredMessage('privacyPolicyDialog');
  const successWhatsappLink = getRequiredElement('contactSuccessWhatsappLink', HTMLAnchorElement);
  const ctaVariantField = getRequiredInput('ctaVariantField');
  const botField = getRequiredInput('botField');
  const hiddenPhoneInput = getRequiredInput('phoneInput');
  const tutorNameInput = getRequiredInput('tutorNameInput');
  const childNameInput = getRequiredInput('childNameInput');
  const childAgeInput = getRequiredInput('childAgeInput');
  const emailInput = getRequiredInput('emailInput');
  const phoneDisplayInput = getRequiredInput('phoneDisplayInput');
  const reasonInput = getRequiredElement('reasonInput', HTMLTextAreaElement);
  const contactConsentInput = getRequiredInput('contactConsentInput');
  const turnstileWidget = form.querySelector<HTMLElement>('#contactTurnstile, .cf-turnstile');

  const sanitizeExistingNameValue = (input: HTMLInputElement) => {
    input.value = sanitizeNameInput(input.value, {
      preserveTrailingSpace: document.activeElement === input,
    });
  };

  sanitizeExistingNameValue(tutorNameInput);
  sanitizeExistingNameValue(childNameInput);

  const successModal = createModalController({
    root: successModalRoot,
    dialog: successDialog,
    initialFocus: successCloseButton,
    restoreFocus: tutorNameInput,
    signal,
  });

  const privacyPolicyModal = createModalController({
    root: privacyPolicyModalRoot,
    dialog: privacyPolicyDialog,
    initialFocus: () => privacyPolicyModalRoot.querySelector<HTMLElement>('[data-modal-close]'),
    restoreFocus: privacyPolicyLink,
    signal,
  });

  const fieldControls = {
    [CONTACT_FORM_FIELDS.tutorName]: {
      input: tutorNameInput,
      error: getRequiredMessage('tutorNameError'),
    },
    [CONTACT_FORM_FIELDS.childName]: {
      input: childNameInput,
      error: getRequiredMessage('childNameError'),
    },
    [CONTACT_FORM_FIELDS.childAge]: {
      input: childAgeInput,
      error: getRequiredMessage('childAgeError'),
    },
    [CONTACT_FORM_FIELDS.email]: {
      input: emailInput,
      error: getRequiredMessage('emailError'),
    },
    [CONTACT_FORM_FIELDS.phone]: {
      input: phoneDisplayInput,
      error: getRequiredMessage('phoneError'),
    },
    [CONTACT_FORM_FIELDS.reason]: {
      input: reasonInput,
      error: getRequiredMessage('reasonError'),
    },
    [CONTACT_FORM_FIELDS.consent]: {
      input: contactConsentInput,
      error: getRequiredMessage('contactConsentError'),
    },
  } as const satisfies Record<ValidatedFieldName, FieldControl>;

  const setSubmitState = (isSubmitting: boolean) => {
    const submitText = getRequiredElement('contactSubmitText', HTMLElement);
    const submitLoader = getRequiredElement('contactSubmitLoader', HTMLElement);

    submitButton.disabled = isSubmitting;
    if (isSubmitting) {
      submitText.classList.add('hidden');
      submitLoader.classList.remove('hidden');
    } else {
      submitText.classList.remove('hidden');
      submitLoader.classList.add('hidden');
    }
  };

  const setGeneralError = (message = '') => {
    generalError.textContent = message;
    generalError.classList.toggle('hidden', !message);
  };

  const setTurnstileError = (message: string) => {
    const currentMessage = generalError.textContent?.trim() ?? '';
    if (!currentMessage || turnstileMessages.has(currentMessage)) {
      setGeneralError(message);
    }
  };

  const clearTurnstileError = () => {
    const currentMessage = generalError.textContent?.trim() ?? '';
    if (turnstileMessages.has(currentMessage)) {
      setGeneralError('');
    }
  };

  const clearTurnstileResponse = () => {
    const turnstileInput = form.querySelector<HTMLInputElement>('input[name="cf-turnstile-response"]');
    if (turnstileInput) {
      turnstileInput.value = '';
    }
  };

  const resetTurnstileWidget = () => {
    clearTurnstileResponse();
    if (!turnstileWidget) return;

    try {
      appWindow.turnstile?.reset(turnstileWidget);
    } catch {
      // Ignore reset failures. The user can still retry manually.
    }
  };

  appWindow.onContactTurnstileSuccess = () => {
    clearTurnstileError();
  };

  appWindow.onContactTurnstileError = () => {
    resetTurnstileWidget();
    setTurnstileError(TURNSTILE_GENERIC_ERROR);
  };

  appWindow.onContactTurnstileExpired = () => {
    resetTurnstileWidget();
    setTurnstileError(TURNSTILE_EXPIRED_ERROR);
  };

  appWindow.onContactTurnstileTimeout = () => {
    resetTurnstileWidget();
    setTurnstileError(TURNSTILE_TIMEOUT_ERROR);
  };

  if (!turnstileDisabled) {
    ensureTurnstileApi();
  }

  setSubmitState(false);

  if (turnstileDisabled) {
    submitButton.disabled = true;
    const submitText = getRequiredElement('contactSubmitText', HTMLElement);
    submitText.textContent = 'Formulario no disponible';
  }

  const setFieldError = (fieldName: ValidatedFieldName, message = '') => {
    const { error: errorElement, input } = fieldControls[fieldName];
    const hasError = Boolean(message);

    errorElement.textContent = message;
    errorElement.classList.toggle('hidden', !hasError);

    if (hasError) {
      input.setAttribute('aria-invalid', 'true');
    } else {
      input.removeAttribute('aria-invalid');
    }

    if (fieldName === CONTACT_FORM_FIELDS.phone) {
      phoneShell.dataset.invalid = hasError ? 'true' : 'false';
    }
  };

  const clearAllFieldErrors = () => {
    fieldOrder.forEach((fieldName) => setFieldError(fieldName, ''));
  };

  const syncPhoneField = () => {
    const state = getArgentinePhoneState(phoneDisplayInput.value);
    phoneDisplayInput.value = state.display;
    hiddenPhoneInput.value = state.canonical;
    return state;
  };

  syncPhoneField();

  const resetFormState = () => {
    const currentCtaVariant = ctaVariantField.value;
    form.reset();
    ctaVariantField.value = currentCtaVariant;
    hiddenPhoneInput.value = '';
    phoneDisplayInput.value = '';
    clearTurnstileResponse();
    phoneShell.dataset.invalid = 'false';
    clearAllFieldErrors();
    setGeneralError('');
  };

  const openSuccessModal = () => {
    trackModalOpen('contact_success');
    successModal.open(submitButton);
  };

  const collectRawValues = (): Partial<Record<keyof ContactFormRequestPayload, string>> => ({
    tutor_nombre: tutorNameInput.value,
    nino_nombre: childNameInput.value,
    nino_edad: childAgeInput.value,
    email: emailInput.value,
    telefono: phoneDisplayInput.value,
    motivo: reasonInput.value,
    autorizacion_contacto: contactConsentInput.checked ? 'on' : '',
    cta_variant: ctaVariantField.value,
    'bot-field': botField.value,
  });

  const normalizeDomValues = () => {
    const phoneState = syncPhoneField();
    const normalized = normalizeContactFormValues({
      ...collectRawValues(),
      telefono: phoneState.canonical || phoneDisplayInput.value,
    });

    tutorNameInput.value = normalized.tutor_nombre;
    childNameInput.value = normalized.nino_nombre;
    childAgeInput.value = normalized.nino_edad;
    emailInput.value = normalized.email;
    phoneDisplayInput.value = phoneState.display;
    hiddenPhoneInput.value = normalized.telefono;
    reasonInput.value = normalized.motivo;

    return normalized;
  };

  const renderFieldErrors = (errors: ContactFormFieldErrors) => {
    fieldOrder.forEach((fieldName) => setFieldError(fieldName, errors[fieldName] ?? ''));
  };

  const focusFirstInvalidField = (errors: ContactFormFieldErrors) => {
    const firstInvalidField = fieldOrder.find((fieldName) => Boolean(errors[fieldName]));
    if (!firstInvalidField) return;
    fieldControls[firstInvalidField].input.focus();
  };

  const validateSingleField = (fieldName: ValidatedFieldName) => {
    const normalized = normalizeDomValues();
    const errors = validateContactFormValues(normalized);
    setFieldError(fieldName, errors[fieldName] ?? '');
    return !errors[fieldName];
  };

  const handleTextBlur = (fieldName: ValidatedFieldName) => () => {
    validateSingleField(fieldName);
  };

  const trackFieldInteractionOnce = (fieldName: ValidatedFieldName) => {
    const { input } = fieldControls[fieldName];
    let hasTracked = false;

    input.addEventListener(
      'focus',
      () => {
        if (hasTracked) return;
        hasTracked = true;
        trackFormInteraction(fieldName);
      },
      { signal },
    );
  };

  const handleInputWhileInvalid = (fieldName: ValidatedFieldName) => () => {
    if (fieldControls[fieldName].error.textContent?.trim()) {
      validateSingleField(fieldName);
    }
  };

  const blurValidatedFields = fieldOrder.map((fieldName) => [fieldName, fieldControls[fieldName].input] as const);
  const liveValidatedFields = [CONTACT_FORM_FIELDS.email, CONTACT_FORM_FIELDS.reason] as const;

  const sanitizeNameField = (input: HTMLInputElement) => {
    input.value = sanitizeNameInput(input.value, { preserveTrailingSpace: true });
  };

  const blockSpaceInEmail = (event: KeyboardEvent) => {
    if (event.key === ' ') {
      event.preventDefault();
    }
  };

  phoneDisplayInput.addEventListener(
    'input',
    () => {
      syncPhoneField();
      handleInputWhileInvalid(CONTACT_FORM_FIELDS.phone)();
    },
    { signal },
  );

  childAgeInput.addEventListener(
    'input',
    () => {
      childAgeInput.value = childAgeInput.value.replace(/\D+/g, '').slice(0, 2);
      handleInputWhileInvalid(CONTACT_FORM_FIELDS.childAge)();
    },
    { signal },
  );

  tutorNameInput.addEventListener(
    'input',
    () => {
      sanitizeNameField(tutorNameInput);
      handleInputWhileInvalid(CONTACT_FORM_FIELDS.tutorName)();
    },
    { signal },
  );

  childNameInput.addEventListener(
    'input',
    () => {
      sanitizeNameField(childNameInput);
      handleInputWhileInvalid(CONTACT_FORM_FIELDS.childName)();
    },
    { signal },
  );

  emailInput.addEventListener('keydown', blockSpaceInEmail, { signal });

  liveValidatedFields.forEach((fieldName) => {
    fieldControls[fieldName].input.addEventListener('input', handleInputWhileInvalid(fieldName), { signal });
  });

  contactConsentInput.addEventListener(
    'change',
    () => {
      if (fieldControls[CONTACT_FORM_FIELDS.consent].error.textContent?.trim()) {
        validateSingleField(CONTACT_FORM_FIELDS.consent);
      }
    },
    { signal },
  );

  blurValidatedFields.forEach(([fieldName, input]) => {
    input.addEventListener('blur', handleTextBlur(fieldName), { signal });
  });
  fieldOrder.forEach((fieldName) => trackFieldInteractionOnce(fieldName));

  privacyPolicyLink.addEventListener(
    'click',
    (event) => {
      event.preventDefault();
      trackModalOpen('privacy_policy');
      privacyPolicyModal.open(privacyPolicyLink);
    },
    { signal },
  );

  successWhatsappLink.addEventListener(
    'click',
    () => {
      trackContactClick('whatsapp', 'success_modal', successWhatsappLink.href);
    },
    { signal },
  );

  form.addEventListener(
    'submit',
    async (event) => {
      event.preventDefault();

      clearAllFieldErrors();
      setGeneralError('');

      const normalizedValues = normalizeDomValues();
      const validationErrors = validateContactFormValues(normalizedValues);
      if (Object.keys(validationErrors).length > 0) {
        renderFieldErrors(validationErrors);
        setGeneralError('Revisá los campos marcados.');
        fieldOrder.forEach((fieldName) => {
          const message = validationErrors[fieldName];
          if (message) {
            trackFormError(fieldName, message);
          }
        });
        focusFirstInvalidField(validationErrors);
        return;
      }

      if (turnstileDisabled) {
        setGeneralError(
          'El formulario no está disponible temporalmente porque falta configurar la verificación de seguridad.',
        );
        return;
      }

      const formData = new FormData(form);
      const turnstileToken = normalizeSingleLineInput(String(formData.get('cf-turnstile-response') ?? ''));
      if (!turnstileToken) {
        setGeneralError(TURNSTILE_REQUIRED_ERROR);
        return;
      }

      const requestBody: ContactFormRequestPayload = {
        ...normalizedValues,
        autorizacion_contacto: 'on',
        'cf-turnstile-response': turnstileToken,
      };

      setSubmitState(true);

      try {
        const response = await fetch('/api/contact', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(requestBody),
        });

        if (response.ok) {
          try {
            trackFormSubmission({
              cta_variant: ctaVariantField.value || undefined,
              form_id: 'contact_form',
            });

            resetFormState();
            openSuccessModal();
          } catch {
            window.location.href = '/gracias';
          }
          return;
        }

        const data = (await response.json().catch(() => ({}))) as Partial<ContactFormErrorResponse>;

        if (response.status === 400 && data.fieldErrors) {
          renderFieldErrors(data.fieldErrors);
          setGeneralError('Revisá los campos marcados.');
          fieldOrder.forEach((fieldName) => {
            const message = data.fieldErrors?.[fieldName];
            if (message) {
              trackFormError(fieldName, message);
            }
          });
          focusFirstInvalidField(data.fieldErrors);
          return;
        }

        const fallbackMessage = data.error || 'Error al enviar. Intentá de nuevo.';
        setGeneralError(fallbackMessage);
        trackFormError('motivo', fallbackMessage);
      } catch {
        setGeneralError('Error al enviar. Intentá de nuevo.');
        trackFormError('motivo', 'Error al enviar. Intentá de nuevo.');
      } finally {
        setSubmitState(false);
      }
    },
    { signal },
  );
};

export const initContactSection = () => {
  setupContactSection();

  if (!appWindow.__contactFormPageLoadBound) {
    document.addEventListener('astro:page-load', setupContactSection);
    appWindow.__contactFormPageLoadBound = true;
  }
};

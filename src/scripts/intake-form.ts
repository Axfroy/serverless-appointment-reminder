import { getArgentinePhoneState } from '../utils/contact-form';
import { validateIntakeFormSubmission } from '../utils/intake';

type ErrorResponse = {
  error?: string;
  fieldErrors?: Record<string, string>;
};

function getRequiredElement<T extends HTMLElement>(id: string, constructor: new () => T): T {
  const element = document.getElementById(id);
  if (!(element instanceof constructor)) {
    throw new Error(`Missing intake element: ${id}`);
  }

  return element;
}

function setMessage(element: HTMLElement, message = '') {
  element.textContent = message;
  element.classList.toggle('hidden', !message);
}

function setState(state: 'loading' | 'unavailable' | 'form' | 'success') {
  const loadingState = getRequiredElement('intakeLoadingState', HTMLDivElement);
  const unavailableState = getRequiredElement('intakeUnavailableState', HTMLDivElement);
  const successState = getRequiredElement('intakeSuccessState', HTMLDivElement);
  const form = getRequiredElement('intakeForm', HTMLFormElement);

  loadingState.classList.toggle('hidden', state !== 'loading');
  unavailableState.classList.toggle('hidden', state !== 'unavailable');
  successState.classList.toggle('hidden', state !== 'success');
  form.classList.toggle('hidden', state !== 'form');
}

function readTokenFromHash(): string {
  const hash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : window.location.hash;
  const params = new URLSearchParams(hash);
  const token = params.get('t')?.trim() ?? '';

  if (token) {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  }

  return token;
}

async function readError(response: Response): Promise<ErrorResponse> {
  try {
    return (await response.json()) as ErrorResponse;
  } catch {
    return { error: 'No fue posible procesar la respuesta.' };
  }
}

function clearFieldErrors(form: HTMLFormElement) {
  form.querySelectorAll<HTMLElement>('[data-error-for]').forEach((element) => {
    setMessage(element);
  });
  form.querySelectorAll<HTMLElement>('[aria-invalid="true"]').forEach((element) => {
    element.setAttribute('aria-invalid', 'false');
  });
  getRequiredElement('intakePhoneFieldShell', HTMLDivElement).dataset.invalid = 'false';
}

function setFieldErrors(form: HTMLFormElement, fieldErrors: Record<string, string> = {}) {
  for (const [fieldName, message] of Object.entries(fieldErrors)) {
    const errorElement = form.querySelector<HTMLElement>(`[data-error-for="${fieldName}"]`);
    if (errorElement) {
      setMessage(errorElement, message);
    }

    const input = form.querySelector<HTMLElement>(`[name="${fieldName}"]`);
    if (input) {
      input.setAttribute('aria-invalid', 'true');
    }

    if (fieldName === 'adulto_telefono') {
      getRequiredElement('intakePhoneFieldShell', HTMLDivElement).dataset.invalid = 'true';
    }
  }
}

function getPayload(form: HTMLFormElement) {
  const formData = new FormData(form);
  const payload: Record<string, string> = {};

  for (const [key, value] of formData.entries()) {
    if (typeof value === 'string') {
      payload[key] = value;
    }
  }

  const turnstileInput = form.querySelector<HTMLInputElement>('input[name="cf-turnstile-response"]');
  payload['cf-turnstile-response'] = turnstileInput?.value ?? '';

  return payload;
}

function syncPhoneValue(displayInput: HTMLInputElement, hiddenInput: HTMLInputElement) {
  const state = getArgentinePhoneState(displayInput.value);
  displayInput.value = state.display;
  hiddenInput.value = state.canonical || state.display;
}

function updateInvoiceVisibility(needsInvoiceInput: HTMLInputElement, invoiceFields: HTMLElement) {
  const visible = needsInvoiceInput.checked;
  invoiceFields.classList.toggle('hidden', !visible);
  invoiceFields.querySelectorAll('input, select').forEach((element) => {
    if (element instanceof HTMLInputElement || element instanceof HTMLSelectElement) {
      element.required = visible;
    }
  });
}

export function initIntakeForm() {
  const form = getRequiredElement('intakeForm', HTMLFormElement);
  const tokenInput = getRequiredElement('intakeTokenInput', HTMLInputElement);
  const phoneDisplayInput = getRequiredElement('intakePhoneDisplayInput', HTMLInputElement);
  const phoneHiddenInput = getRequiredElement('intakePhoneInput', HTMLInputElement);
  const submitButton = getRequiredElement('intakeSubmitButton', HTMLButtonElement);
  const formError = getRequiredElement('intakeFormError', HTMLParagraphElement);
  const unavailableMessage = getRequiredElement('intakeUnavailableMessage', HTMLParagraphElement);
  const needsInvoiceInput = getRequiredElement('needsInvoiceInput', HTMLInputElement);
  const invoiceFields = getRequiredElement('invoiceFields', HTMLDivElement);

  const token = readTokenFromHash();

  if (!token) {
    setMessage(
      unavailableMessage,
      'El enlace no está disponible. Si necesitás cargar o corregir datos, pedí un nuevo enlace.',
    );
    setState('unavailable');
    return;
  }

  tokenInput.value = token;
  updateInvoiceVisibility(needsInvoiceInput, invoiceFields);

  needsInvoiceInput.addEventListener('change', () => {
    updateInvoiceVisibility(needsInvoiceInput, invoiceFields);
  });

  phoneDisplayInput.addEventListener('input', () => {
    syncPhoneValue(phoneDisplayInput, phoneHiddenInput);
  });

  phoneDisplayInput.addEventListener('blur', () => {
    syncPhoneValue(phoneDisplayInput, phoneHiddenInput);
  });

  void fetch('/api/intake/validate-token', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ token }),
  })
    .then(async (response) => {
      if (!response.ok) {
        const errorPayload = await readError(response);
        setMessage(
          unavailableMessage,
          errorPayload.error ??
            'El enlace no está disponible. Si necesitás cargar o corregir datos, pedí un nuevo enlace.',
        );
        setState('unavailable');
        return;
      }

      setState('form');
    })
    .catch(() => {
      setMessage(unavailableMessage, 'No pudimos verificar el enlace. Intentá nuevamente en unos minutos.');
      setState('unavailable');
    });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    syncPhoneValue(phoneDisplayInput, phoneHiddenInput);
    clearFieldErrors(form);
    setMessage(formError);

    const payload = getPayload(form);
    const validation = validateIntakeFormSubmission(payload);

    if (!validation.isValid) {
      setFieldErrors(form, validation.fieldErrors);
      setMessage(formError, 'Revisá los campos marcados.');
      return;
    }

    if (form.dataset.turnstileMode === 'required' && !payload['cf-turnstile-response']) {
      setMessage(formError, 'Completá la verificación de seguridad para enviar el formulario.');
      return;
    }

    submitButton.disabled = true;

    void fetch('/api/intake/submit', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    })
      .then(async (response) => {
        if (!response.ok) {
          const errorPayload = await readError(response);
          setFieldErrors(form, errorPayload.fieldErrors);
          setMessage(formError, errorPayload.error ?? 'No fue posible enviar los datos. Intentá de nuevo.');
          return;
        }

        form.reset();
        setState('success');
      })
      .catch(() => {
        setMessage(formError, 'No fue posible enviar los datos. Intentá de nuevo.');
      })
      .finally(() => {
        submitButton.disabled = false;
      });
  });
}

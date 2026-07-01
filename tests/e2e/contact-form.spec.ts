import { expect, test, type Locator, type Page, type Route } from '@playwright/test';

import {
  CONTACT_FIELD_LIMITS,
  getArgentinePhoneState,
  sanitizeNameInput,
  validateContactFormSubmission,
} from '../../src/utils/contact-form';

type CapturedSubmission = Record<string, string>;
type DataLayerEvent = {
  event?: string;
  cta_variant?: string;
  [key: string]: unknown;
};

const REQUIRED_MESSAGES = {
  tutorNombre: 'Ingresá nombre completo.',
  email: 'Ingresá tu correo electrónico.',
  telefono: 'Ingresá un teléfono de contacto.',
  motivo: 'Contanos brevemente el motivo de consulta.',
  consent: 'Necesitás aceptar la autorización de contacto.',
} as const;

function buildPayload(overrides: Partial<CapturedSubmission> = {}): CapturedSubmission {
  return {
    tutor_nombre: 'María García',
    nino_nombre: '',
    nino_edad: '',
    email: 'maria@example.com',
    telefono: '+5491100000000',
    motivo: 'Quisiera coordinar una primera entrevista.',
    autorizacion_contacto: 'on',
    cta_variant: 'a',
    'bot-field': '',
    ...overrides,
  };
}

function getRequestJson(request: { postData(): string | null }): CapturedSubmission {
  const body = request.postData();
  if (!body) {
    throw new Error('Expected JSON payload for /api/contact');
  }

  return JSON.parse(body) as CapturedSubmission;
}

function getForm(page: Page) {
  return {
    tutorName: page.getByLabel(/Nombre completo/i),
    childName: page.getByLabel(/Nombre de tu hijo\/a/i),
    childAge: page.getByLabel(/Edad de tu hijo\/a/i),
    email: page.getByLabel(/Correo electrónico/i),
    phone: page.getByLabel(/Teléfono de contacto/i),
    reason: page.getByRole('textbox', { name: /gustar[ií]a consultar/i }),
    consent: page.getByRole('checkbox', { name: /Confirmo que soy padre\/madre\/tutor/i }),
    submitButton: page.getByRole('button', { name: 'Solicitar primera entrevista' }),
    successDialog: page.getByRole('dialog', { name: 'Gracias por escribir' }),
    successCloseButton: page.getByRole('button', { name: 'Entendido' }),
    privacyLink: page.locator('#contactForm').getByRole('link', { name: 'Política de Privacidad' }),
    privacyDialog: page.getByRole('dialog', { name: 'Política de Privacidad' }),
    privacyCloseButton: page.getByRole('button', { name: 'Cerrar política de privacidad' }),
    privacyPageLink: page.getByRole('link', { name: 'Abrir página completa' }),
    form: page.locator('#contactForm'),
  };
}

async function getTopDistanceBelowNav(page: Page, target: Locator) {
  const navBottom = await page.locator('#siteNav').evaluate((element) => element.getBoundingClientRect().bottom);
  const targetTop = await target.evaluate((element) => element.getBoundingClientRect().top);

  return targetTop - navBottom;
}

async function getSectionStartDistanceBelowNav(page: Page, sectionId: string) {
  const navBottom = await page.locator('#siteNav').evaluate((element) => element.getBoundingClientRect().bottom);
  const sectionTop = await page
    .locator(`#${sectionId} [data-section-anchor], #${sectionId}`)
    .first()
    .evaluate((element) => element.getBoundingClientRect().top);

  return sectionTop - navBottom;
}

async function expectSectionStartBelowFixedNav(page: Page, sectionId: string) {
  await expect.poll(() => getSectionStartDistanceBelowNav(page, sectionId)).toBeGreaterThanOrEqual(0);
  await expect.poll(() => getSectionStartDistanceBelowNav(page, sectionId)).toBeLessThanOrEqual(8);
}

async function expectVisibleBelowFixedNav(page: Page, target: Locator) {
  await expect(target).toBeInViewport();
  await expect.poll(() => getTopDistanceBelowNav(page, target)).toBeGreaterThanOrEqual(0);
  await expect
    .poll(() => target.evaluate((element) => element.getBoundingClientRect().top))
    .toBeLessThan((page.viewportSize()?.height ?? 0) / 2);
}

async function injectTurnstileToken(page: Page, token = 'turnstile-test-token') {
  await page.locator('#contactForm').evaluate((form, turnstileToken) => {
    let tokenInput = form.querySelector<HTMLInputElement>('input[name="cf-turnstile-response"]');
    if (!tokenInput) {
      tokenInput = document.createElement('input');
      tokenInput.type = 'hidden';
      tokenInput.name = 'cf-turnstile-response';
      form.appendChild(tokenInput);
    }

    tokenInput.value = turnstileToken;
  }, token);
}

async function mockContactEndpoint(page: Page, handler: (route: Route) => Promise<void> | void): Promise<void> {
  await page.route('**/api/contact', handler);
}

async function fillValidForm(page: Page, overrides: Partial<Record<string, string>> = {}) {
  const form = getForm(page);
  await form.tutorName.fill(overrides.tutor_nombre ?? 'María García');
  await form.childName.fill(overrides.nino_nombre ?? '');
  await form.childAge.fill(overrides.nino_edad ?? '');
  await form.email.fill(overrides.email ?? 'maria@example.com');
  await form.phone.fill(overrides.telefono ?? '1100000000');
  await form.reason.fill(overrides.motivo ?? 'Quisiera coordinar una primera entrevista.');

  if (overrides.autorizacion_contacto !== 'off') {
    await form.consent.check();
  }

  await injectTurnstileToken(page);
}

test('shared helpers normalize names and Argentine phone values', () => {
  expect(sanitizeNameInput('  María 123! García🙂  ')).toBe('María García');
  expect(sanitizeNameInput('Juan ', { preserveTrailingSpace: true })).toBe('Juan ');
  expect(sanitizeNameInput('Juan  Perez', { preserveTrailingSpace: true })).toBe('Juan Perez');
  expect(getArgentinePhoneState('1100000000')).toMatchObject({
    localDigits: '1100000000',
    display: '11 0000-0000',
    canonical: '+5491100000000',
  });
  expect(getArgentinePhoneState('+54 9 11 0000-0000')).toMatchObject({
    localDigits: '1100000000',
    display: '11 0000-0000',
    canonical: '+5491100000000',
  });
});

test('shared validation accepts representative payloads and optional child fields', () => {
  const validSubmission = validateContactFormSubmission(buildPayload());
  expect(validSubmission.isValid).toBe(true);
  expect(validSubmission.values).toMatchObject({
    tutor_nombre: 'María García',
    nino_nombre: '',
    nino_edad: '',
    email: 'maria@example.com',
    telefono: '+5491100000000',
    motivo: 'Quisiera coordinar una primera entrevista.',
    autorizacion_contacto: 'on',
  });

  const childSubmission = validateContactFormSubmission(
    buildPayload({
      nino_nombre: 'Leo',
      nino_edad: '21',
      email: 'maria+turno@example.com',
      telefono: '5491100000000',
      motivo: 'Necesito coordinar una entrevista.',
    }),
  );

  expect(childSubmission.isValid).toBe(true);
  expect(childSubmission.values).toMatchObject({
    nino_nombre: 'Leo',
    nino_edad: '21',
    email: 'maria+turno@example.com',
    telefono: '+5491100000000',
  });
});

test('shared validation rejects the expected field-level failures', () => {
  const invalidCases = [
    {
      name: 'requires tutor name',
      overrides: { tutor_nombre: '' },
      field: 'tutor_nombre',
      message: REQUIRED_MESSAGES.tutorNombre,
    },
    {
      name: 'rejects tutor names with digits',
      overrides: { tutor_nombre: 'María 123' },
      field: 'tutor_nombre',
      message: 'Nombre completo solo puede incluir letras y espacios.',
    },
    {
      name: 'rejects names with emoji or punctuation',
      overrides: { nino_nombre: 'Leo🙂!' },
      field: 'nino_nombre',
      message: 'El nombre del niño/a solo puede incluir letras y espacios.',
    },
    {
      name: 'requires email',
      overrides: { email: '' },
      field: 'email',
      message: REQUIRED_MESSAGES.email,
    },
    {
      name: 'rejects malformed email addresses',
      overrides: { email: 'maria..test@example' },
      field: 'email',
      message: 'Ingresá un correo electrónico válido.',
    },
    {
      name: 'rejects email addresses with spaces',
      overrides: { email: ' maria@example.com ' },
      field: 'email',
      message: 'Ingresá un correo electrónico válido.',
    },
    {
      name: 'requires phone',
      overrides: { telefono: '' },
      field: 'telefono',
      message: REQUIRED_MESSAGES.telefono,
    },
    {
      name: 'rejects phone numbers with too few digits',
      overrides: { telefono: '1234' },
      field: 'telefono',
      message: 'Ingresá los 10 dígitos locales. Ej: 11 2233-4455.',
    },
    {
      name: 'requires motivo',
      overrides: { motivo: '' },
      field: 'motivo',
      message: REQUIRED_MESSAGES.motivo,
    },
    {
      name: 'rejects a motivo that is too short',
      overrides: { motivo: 'Cu' },
      field: 'motivo',
      message: 'El motivo debe tener al menos 5 caracteres.',
    },
    {
      name: 'requires consent',
      overrides: { autorizacion_contacto: '' },
      field: 'autorizacion_contacto',
      message: REQUIRED_MESSAGES.consent,
    },
    {
      name: 'rejects invalid child ages',
      overrides: { nino_edad: '22' },
      field: 'nino_edad',
      message: 'Ingresá una edad válida entre 0 y 21.',
    },
  ] as const;

  for (const testCase of invalidCases) {
    const result = validateContactFormSubmission(buildPayload(testCase.overrides));
    expect(result.isValid, testCase.name).toBe(false);
    expect(result.fieldErrors).toMatchObject({
      [testCase.field]: testCase.message,
    });
  }
});

test('shared validation respects length and age boundaries', () => {
  const exactLengthSubmission = validateContactFormSubmission(
    buildPayload({
      tutor_nombre: 'A'.repeat(CONTACT_FIELD_LIMITS.nameMax),
      email: `${'a'.repeat(35)}@b.co`,
      motivo: 'A'.repeat(CONTACT_FIELD_LIMITS.reasonMax),
      nino_edad: '0',
    }),
  );

  expect(exactLengthSubmission.isValid).toBe(true);
  expect(exactLengthSubmission.values.tutor_nombre).toHaveLength(CONTACT_FIELD_LIMITS.nameMax);
  expect(exactLengthSubmission.values.email).toHaveLength(CONTACT_FIELD_LIMITS.emailMax);
  expect(exactLengthSubmission.values.motivo).toHaveLength(CONTACT_FIELD_LIMITS.reasonMax);

  const overLimitSubmission = validateContactFormSubmission(
    buildPayload({
      tutor_nombre: 'A'.repeat(CONTACT_FIELD_LIMITS.nameMax + 1),
      email: `${'a'.repeat(36)}@b.co`,
      motivo: 'A'.repeat(CONTACT_FIELD_LIMITS.reasonMax + 1),
      nino_edad: '22',
    }),
  );

  expect(overLimitSubmission.isValid).toBe(false);
  expect(overLimitSubmission.fieldErrors).toMatchObject({
    tutor_nombre: `Nombre completo no puede superar ${CONTACT_FIELD_LIMITS.nameMax} caracteres.`,
    email: 'Ingresá un correo electrónico válido.',
    motivo: `El motivo no puede superar ${CONTACT_FIELD_LIMITS.reasonMax} caracteres.`,
    nino_edad: `Ingresá una edad válida entre 0 y ${CONTACT_FIELD_LIMITS.childAgeMax}.`,
  });
});

test('contact form sanitizes names, formats the phone field, and submits a canonical payload', async ({ page }) => {
  const submissions: CapturedSubmission[] = [];

  await mockContactEndpoint(page, async (route) => {
    submissions.push(getRequestJson(route.request()));

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true }),
    });
  });

  await page.goto('/');

  const form = getForm(page);
  await expect(form.tutorName).toHaveJSProperty('required', true);
  await expect(form.email).toHaveJSProperty('required', true);
  await expect(form.phone).toHaveJSProperty('required', true);
  await expect(form.reason).toHaveJSProperty('required', true);
  await expect(form.consent).toHaveJSProperty('required', true);
  await expect(form.childName).toHaveJSProperty('required', false);
  await expect(form.childAge).toHaveJSProperty('required', false);
  await expect(form.reason).toHaveCSS('resize', 'none');

  await fillValidForm(page, {
    tutor_nombre: 'María 123🙂',
    nino_nombre: 'Leo 7!',
  });

  await expect(form.tutorName).toHaveValue('María');
  await expect(form.childName).toHaveValue('Leo');
  await expect(form.phone).toHaveValue('11 0000-0000');

  await form.submitButton.click();

  await expect.poll(() => submissions.length).toBe(1);
  await expect(form.successDialog).toBeVisible();
  await expect(form.successDialog).toContainText('Solicitud enviada');
  await expect(form.successDialog).toContainText('coordinar una primera entrevista');
  let leadEvent: DataLayerEvent | null = null;
  await expect
    .poll(async () => {
      leadEvent = await page.evaluate(() => {
        const dataLayer = (window as Window & { dataLayer?: Array<DataLayerEvent> }).dataLayer ?? [];
        return dataLayer.find((entry) => entry.event === 'generate_lead') ?? null;
      });
      return leadEvent ? 'found' : 'missing';
    })
    .toBe('found');
  expect(leadEvent).toEqual(
    expect.objectContaining({
      event: 'generate_lead',
      lead_channel: 'contact_form',
      form_id: 'contact_form',
      cta_variant: expect.stringMatching(/^[a-c]$/),
    }),
  );
  expect(submissions[0]).toMatchObject({
    tutor_nombre: 'María',
    nino_nombre: 'Leo',
    nino_edad: '',
    email: 'maria@example.com',
    telefono: '+5491100000000',
    motivo: 'Quisiera coordinar una primera entrevista.',
    autorizacion_contacto: 'on',
    'cf-turnstile-response': 'turnstile-test-token',
    cta_variant: expect.stringMatching(/^[a-c]$/),
  });
  expect(leadEvent).not.toBeNull();
  if (!leadEvent) {
    throw new Error('Expected a generate_lead event in the dataLayer.');
  }
  const leadEventRecord = leadEvent as unknown as DataLayerEvent;
  expect(leadEventRecord.cta_variant).toBe(submissions[0].cta_variant);
  expect(submissions[0]['bot-field']).toBe('');

  await form.successCloseButton.click();
  await expect(form.successDialog).toBeHidden();
  await expect(form.tutorName).toBeFocused();
  await expect(form.tutorName).toHaveValue('');
  await expect(form.phone).toHaveValue('');
});

test('contact form allows composing multi-word names while typing', async ({ page }) => {
  await page.goto('/');

  const form = getForm(page);

  await form.tutorName.pressSequentially('Maria Jose');
  await expect(form.tutorName).toHaveValue('Maria Jose');

  await form.childName.pressSequentially('Juan Cruz');
  await expect(form.childName).toHaveValue('Juan Cruz');
});

test('contact form handles Turnstile callbacks with friendly inline feedback', async ({ page }) => {
  await page.goto('/');

  const form = getForm(page);
  await form.tutorName.focus();

  await expect
    .poll(() =>
      page.evaluate(() => ({
        error: typeof (window as Window & { onContactTurnstileError?: unknown }).onContactTurnstileError,
        success: typeof (window as Window & { onContactTurnstileSuccess?: unknown }).onContactTurnstileSuccess,
        expired: typeof (window as Window & { onContactTurnstileExpired?: unknown }).onContactTurnstileExpired,
        timeout: typeof (window as Window & { onContactTurnstileTimeout?: unknown }).onContactTurnstileTimeout,
      })),
    )
    .toEqual({
      error: 'function',
      success: 'function',
      expired: 'function',
      timeout: 'function',
    });

  await page.evaluate(() => {
    (window as Window & { onContactTurnstileError?: (errorCode?: string) => void }).onContactTurnstileError?.('600010');
  });
  await expect(
    page.getByText('La verificación de seguridad falló. Probá recargando la página o intentá nuevamente.'),
  ).toBeVisible();

  await page.evaluate(() => {
    (window as Window & { onContactTurnstileSuccess?: (token: string) => void }).onContactTurnstileSuccess?.(
      'turnstile-ok-token',
    );
  });
  await expect(
    page.getByText('La verificación de seguridad falló. Probá recargando la página o intentá nuevamente.'),
  ).toBeHidden();

  await page.evaluate(() => {
    (window as Window & { onContactTurnstileExpired?: () => void }).onContactTurnstileExpired?.();
  });
  await expect(
    page.getByText('La verificación de seguridad venció. Completala otra vez para enviar el formulario.'),
  ).toBeVisible();

  await page.evaluate(() => {
    (window as Window & { onContactTurnstileTimeout?: () => void }).onContactTurnstileTimeout?.();
  });
  await expect(
    page.getByText('La verificación de seguridad tardó demasiado. Intentá nuevamente cuando estés listo.'),
  ).toBeVisible();
});

test('contact form normalizes a pasted Argentine phone before submit', async ({ page }) => {
  const submissions: CapturedSubmission[] = [];

  await mockContactEndpoint(page, async (route) => {
    submissions.push(getRequestJson(route.request()));

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true }),
    });
  });

  await page.goto('/');

  const form = getForm(page);
  await fillValidForm(page);

  await form.phone.evaluate((input, pastedValue) => {
    const htmlInput = input as HTMLInputElement;
    htmlInput.value = pastedValue;
    htmlInput.dispatchEvent(new Event('input', { bubbles: true }));
  }, '+54 9 11 0000-0000');
  await expect(form.phone).toHaveValue('11 0000-0000');

  await form.submitButton.click();

  await expect.poll(() => submissions.length).toBe(1);
  expect(submissions[0]).toMatchObject({
    telefono: '+5491100000000',
    autorizacion_contacto: 'on',
    'cf-turnstile-response': 'turnstile-test-token',
  });
});

test('contact form blocks invalid client input before the request is sent', async ({ page }) => {
  let requestCount = 0;

  await mockContactEndpoint(page, async (route) => {
    requestCount += 1;

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true }),
    });
  });

  await page.goto('/');

  const form = getForm(page);

  await form.tutorName.fill('María 123');
  await form.tutorName.blur();
  await expect(form.tutorName).toHaveValue('María');
  await form.email.fill('correo-invalido');
  await form.phone.fill('1234');
  await form.reason.fill('Cu');
  await form.submitButton.click();

  await expect(page.getByText('Ingresá un correo electrónico válido.')).toBeVisible();
  await expect(page.getByText('Ingresá los 10 dígitos locales. Ej: 11 2233-4455.')).toBeVisible();
  await expect(page.getByText('El motivo debe tener al menos 5 caracteres.')).toBeVisible();
  await expect(page.getByText(REQUIRED_MESSAGES.consent)).toBeVisible();
  expect(requestCount).toBe(0);
});

test('contact form blocks an invalid child age before the request is sent', async ({ page }) => {
  let requestCount = 0;

  await mockContactEndpoint(page, async (route) => {
    requestCount += 1;

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true }),
    });
  });

  await page.goto('/');

  const form = getForm(page);
  await fillValidForm(page, { nino_edad: '22' });
  await form.submitButton.click();

  await expect(page.getByText('Ingresá una edad válida entre 0 y 21.')).toBeVisible();
  expect(requestCount).toBe(0);
});

test('contact form renders backend validation errors after client validation passes', async ({ page }) => {
  let requestCount = 0;

  await mockContactEndpoint(page, async (route) => {
    requestCount += 1;

    await route.fulfill({
      status: 400,
      contentType: 'application/json',
      body: JSON.stringify({
        error: 'Datos inválidos',
        fieldErrors: {
          email: 'Ingresá un correo electrónico válido.',
          motivo: 'Usá texto simple, sin símbolos especiales ni enlaces.',
        },
      }),
    });
  });

  await page.goto('/');

  const form = getForm(page);
  await fillValidForm(page);
  await form.submitButton.click();

  await expect(page.getByText('Revisá los campos marcados.')).toBeVisible();
  await expect(page.getByText('Ingresá un correo electrónico válido.')).toBeVisible();
  await expect(page.getByText('Usá texto simple, sin símbolos especiales ni enlaces.')).toBeVisible();
  expect(requestCount).toBe(1);
});

test('privacy policy opens in a modal and restores focus to the trigger', async ({ page }) => {
  await page.goto('/');

  let form = getForm(page);
  await form.privacyLink.click();

  await expect(form.privacyDialog).toBeVisible();
  await expect(form.privacyDialog).toContainText('Los datos enviados desde el formulario se utilizan exclusivamente');
  await expect(page).toHaveURL(/\/$/);

  await form.privacyCloseButton.click();
  await expect(form.privacyDialog).toBeHidden();
  await expect(form.privacyLink).toBeFocused();

  await form.privacyLink.click();
  await expect(form.privacyDialog).toBeVisible();
  await form.privacyPageLink.click();
  await expect(page).toHaveURL(/\/privacidad\/?$/);

  await page.getByRole('link', { name: 'Volver al formulario de contacto' }).click();
  await expect(page).toHaveURL(/\/#contacto$/);
  await expectSectionStartBelowFixedNav(page, 'contacto');
  await expectVisibleBelowFixedNav(
    page,
    page.getByRole('heading', { level: 2, name: 'Solicitar una primera entrevista' }),
  );

  form = getForm(page);
  await form.privacyLink.click();
  await expect(form.privacyDialog).toBeVisible();
});

test('contact form shows a generic error for non-validation backend failures', async ({ page }) => {
  await mockContactEndpoint(page, async (route) => {
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: '',
    });
  });

  await page.goto('/');

  const form = getForm(page);
  await fillValidForm(page);
  await form.submitButton.click();

  await expect(page.getByText('Error al enviar. Intentá de nuevo.')).toBeVisible();
});

test('home contact links point to #contacto and use the new first interview copy', async ({ page }) => {
  await page.goto('/');

  await expect(page.getByRole('heading', { name: 'Solicitar una primera entrevista' })).toBeVisible();
  await expect(page.locator('#heroPrimaryCta')).toHaveAttribute('href', '#contacto');
  await expect(page.locator('#approachPrimaryCta')).toHaveAttribute('href', '#contacto');
  await expect(
    page.getByRole('navigation', { name: 'Navegación del pie de página' }).getByRole('link', { name: 'Contacto' }),
  ).toHaveAttribute('href', '#contacto');
});

test('desktop nav anchor links keep section headings below the fixed nav', async ({ page }) => {
  await page.goto('/');

  const desktopAnchorCases = [
    {
      linkName: 'Sobre mí',
      sectionId: 'sobre-mi',
      target: page.getByRole('heading', { level: 2, name: '¡Hola! Te damos la bienvenida' }),
    },
    {
      linkName: 'Enfoque TCC',
      sectionId: 'enfoque',
      target: page.getByRole('heading', { level: 2, name: '¿Por qué elegir este enfoque?' }),
    },
    {
      linkName: 'Preguntas',
      sectionId: 'faq',
      target: page.getByRole('heading', { level: 2, name: 'Preguntas frecuentes sobre terapia infantojuvenil' }),
    },
  ] as const;

  for (const anchorCase of desktopAnchorCases) {
    await page.locator('#siteNav').getByRole('link', { name: anchorCase.linkName, exact: true }).click();
    await expectSectionStartBelowFixedNav(page, anchorCase.sectionId);
    await expectVisibleBelowFixedNav(page, anchorCase.target);
  }
});

test('mobile hero CTA keeps contact section aligned below the fixed nav on repeated visits', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');

  const mobileHeroCta = page.locator('#heroPrimaryCta');
  await expect(mobileHeroCta).toHaveAttribute('href', '#contacto');
  await mobileHeroCta.click();
  await expect(page).toHaveURL(/\/#contacto$/);
  await expectSectionStartBelowFixedNav(page, 'contacto');
  await expectVisibleBelowFixedNav(
    page,
    page.getByRole('heading', { level: 2, name: 'Solicitar una primera entrevista' }),
  );

  await page.locator('#siteNav').getByRole('link', { name: 'Consultorio de Psicología' }).click();
  await expect(page).toHaveURL(/\/#inicio$/);

  await mobileHeroCta.click();
  await expect(page).toHaveURL(/\/#contacto$/);
  await expectSectionStartBelowFixedNav(page, 'contacto');
  await expectVisibleBelowFixedNav(
    page,
    page.getByRole('heading', { level: 2, name: 'Solicitar una primera entrevista' }),
  );
});

test('thanks page and legal back-links stay available as fallbacks', async ({ page }) => {
  await page.goto('/gracias');
  await expect(page.getByRole('heading', { name: 'Solicitud enviada' })).toBeVisible();

  await page.goto('/privacidad');
  await expect(page.getByRole('link', { name: 'Volver al formulario de contacto' })).toHaveAttribute(
    'href',
    '/#contacto',
  );

  await page.goto('/emergencias');
  await expect(page.getByRole('link', { name: 'Ir al formulario de contacto' })).toHaveAttribute('href', '/#contacto');
});

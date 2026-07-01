import { expect, test } from '@playwright/test';

import {
  trackContactClick,
  trackCtaClick,
  trackEvent,
  trackFormSubmission,
  trackModalOpen,
} from '../../src/utils/gtag';

interface WindowWithDataLayer {
  dataLayer?: Array<Record<string, string | number | boolean | undefined>>;
}

function setTestWindow(value: WindowWithDataLayer): void {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value,
    writable: true,
  });
}

test.describe('gtag tracking utilities', () => {
  test.afterEach(() => {
    Reflect.deleteProperty(globalThis, 'window');
  });

  test('creates dataLayer when it does not exist and pushes custom events', () => {
    setTestWindow({});

    trackEvent({
      event: 'custom_event',
      event_category: 'custom',
      event_label: 'first',
    });

    const windowWithLayer = globalThis.window as unknown as WindowWithDataLayer;
    expect(windowWithLayer.dataLayer).toEqual([
      {
        event: 'custom_event',
        event_category: 'custom',
        event_label: 'first',
      },
    ]);
  });

  test('pushes predefined tracking events for lead generation, CTAs, contact clicks, and modals', () => {
    setTestWindow({ dataLayer: [] });

    trackFormSubmission({ cta_variant: 'b', form_id: 'contact_form' });
    trackCtaClick('hero_primary', 'b', '#contacto');
    trackContactClick('whatsapp', 'success_modal', 'https://wa.me/5491100000000');
    trackModalOpen('privacy_policy');

    const windowWithLayer = globalThis.window as unknown as WindowWithDataLayer;
    expect(windowWithLayer.dataLayer).toHaveLength(4);
    expect(windowWithLayer.dataLayer?.[0]).toMatchObject({
      event: 'generate_lead',
      event_category: 'contact',
      cta_variant: 'b',
      form_id: 'contact_form',
    });
    expect(windowWithLayer.dataLayer?.[1]).toMatchObject({
      event: 'cta_click',
      cta_location: 'hero_primary',
      cta_variant: 'b',
    });
    expect(windowWithLayer.dataLayer?.[2]).toMatchObject({
      event: 'click_whatsapp',
      contact_location: 'success_modal',
    });
    expect(windowWithLayer.dataLayer?.[3]).toMatchObject({
      event: 'modal_open',
      event_label: 'privacy_policy',
    });
  });
});

/**
 * Google Analytics 4 (via GTM/gtag) event tracking utilities
 */

interface GtagEvent {
  event: string;
  [key: string]: string | number | boolean | undefined;
}

type DirectGtag = (
  command: 'event',
  eventName: string,
  params?: Record<string, string | number | boolean | undefined>,
) => void;
type ContactChannel = 'whatsapp' | 'phone' | 'email' | 'map' | 'social';

/**
 * Push an event to the Google Analytics dataLayer
 * Used with both GTM and direct GA4 implementation
 */
export function trackEvent(eventData: GtagEvent): void {
  if (typeof window === 'undefined') return;

  const gtagWindow = window as unknown as {
    __directGaEnabled?: boolean;
    dataLayer?: GtagEvent[];
    gtag?: DirectGtag;
  };

  if (gtagWindow.__directGaEnabled && typeof gtagWindow.gtag === 'function') {
    const { event, ...params } = eventData;
    gtagWindow.gtag('event', event, params);
    return;
  }

  const dataLayer = gtagWindow.dataLayer ?? [];
  dataLayer.push(eventData);
  gtagWindow.dataLayer = dataLayer;
}

/**
 * Track form submission success as a conversion
 * This is the primary conversion event for the contact form
 */
export function trackFormSubmission(params: Record<string, string | number | boolean | undefined> = {}): void {
  trackEvent({
    event: 'generate_lead',
    event_category: 'contact',
    event_label: 'contact_form',
    lead_channel: 'contact_form',
    ...params,
  });
}

/**
 * Track form validation errors
 * Useful for understanding where users struggle
 */
export function trackFormError(fieldName: string, errorMessage: string): void {
  trackEvent({
    event: 'form_error',
    event_category: 'contact',
    event_label: fieldName,
    field_name: fieldName,
    error_message: errorMessage,
  });
}

/**
 * Track form focus (when user starts engaging)
 */
export function trackFormInteraction(fieldName: string): void {
  trackEvent({
    event: 'form_field_interaction',
    event_category: 'contact',
    event_label: fieldName,
    field_name: fieldName,
  });
}

/**
 * Track navigation to different sections
 */
export function trackSectionNavigation(sectionId: string): void {
  trackEvent({
    event: 'scroll_to_section',
    event_category: 'navigation',
    event_label: sectionId,
    section_id: sectionId,
  });
}

/**
 * Track external link clicks (WhatsApp, etc.)
 */
export function trackExternalLink(label: string, url: string): void {
  trackEvent({
    event: 'external_link_click',
    event_category: 'engagement',
    event_label: label,
    link_url: url,
  });
}

export function trackCtaVariantExposure(variant: string, location: string): void {
  trackEvent({
    event: 'cta_variant_exposure',
    event_category: 'engagement',
    event_label: location,
    cta_location: location,
    cta_variant: variant,
  });
}

export function trackCtaClick(location: string, variant?: string, href?: string): void {
  trackEvent({
    event: 'cta_click',
    event_category: 'engagement',
    event_label: location,
    cta_location: location,
    cta_variant: variant,
    link_url: href,
  });
}

export function trackContactClick(
  channel: ContactChannel,
  location: string,
  href: string,
  socialNetwork?: string,
): void {
  trackEvent({
    event: `click_${channel}`,
    event_category: 'contact',
    event_label: location,
    contact_location: location,
    link_url: href,
    social_network: socialNetwork,
  });
}

/**
 * Track modal opens (privacy policy, success, etc.)
 */
export function trackModalOpen(modalName: string): void {
  trackEvent({
    event: 'modal_open',
    event_category: 'engagement',
    event_label: modalName,
  });
}

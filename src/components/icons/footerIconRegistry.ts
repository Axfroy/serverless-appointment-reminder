import IconClockStroke from './IconClockStroke.astro';
import IconFacebook from './IconFacebook.astro';
import IconInstagram from './IconInstagram.astro';
import IconLinkedin from './IconLinkedin.astro';
import IconMailStroke from './IconMailStroke.astro';
import IconMapPinStroke from './IconMapPinStroke.astro';
import IconPhoneStroke from './IconPhoneStroke.astro';
import IconWhatsappBrandFilled from './IconWhatsappBrandFilled.astro';

export const footerMetaIcons = {
  mapPin: IconMapPinStroke,
  clock: IconClockStroke,
  floatingWhatsapp: IconWhatsappBrandFilled,
} as const;

export const socialIconByKey = {
  instagram: IconInstagram,
  linkedin: IconLinkedin,
  facebook: IconFacebook,
} as const;

export const contactIconByKey = {
  phone: IconPhoneStroke,
  email: IconMailStroke,
} as const;

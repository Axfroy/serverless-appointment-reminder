import { SITE } from '../utils/constants';

export const PRIVACY_POLICY = {
  title: 'Política de Privacidad',
  paragraphs: [
    'Los datos enviados desde el formulario se utilizan exclusivamente para responder consultas y coordinar una primera entrevista.',
    'El formulario privado de inicio de terapia se utiliza únicamente para ordenar datos administrativos, de contacto y facturación cuando el inicio del espacio ya fue confirmado.',
    'No se solicita información clínica sensible por estos canales. En caso de compartir datos adicionales por correo o mensajería, se tratarán de forma confidencial y conforme a la normativa aplicable.',
    `Podés solicitar actualización o eliminación de tus datos escribiendo a ${SITE.email}.`,
  ],
  backLinkLabel: 'Volver al formulario de contacto',
} as const;

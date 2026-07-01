import type { ImageMetadata } from 'astro';

import aboutImage from '../assets/images/about.png';
import heroImage from '../assets/images/hero.webp';
import type { CtaVariant } from '../utils/types';

export interface NavItem {
  label: string;
  href: `#${string}`;
}

export interface HeroContent {
  titleStart: string;
  titleHighlight: string;
  mobileTitleStart?: string;
  mobileTitleHighlight?: string;
  description: string;
  mobileDescription?: string;
  image: ImageMetadata;
  imageAlt: string;
  primaryHref: `#${string}`;
  secondaryHref: `#${string}`;
  secondaryLabel: string;
  defaultVariant: CtaVariant;
}

export interface AboutHighlight {
  title: string;
  desc: string;
}

export interface AboutContent {
  eyebrow: string;
  title: string;
  intro: string;
  details: string;
  highlights: readonly AboutHighlight[];
  credentials: string;
  image: ImageMetadata;
  imageAlt: string;
}

export interface ApproachPillar {
  num: string;
  color: 'serene' | 'accent' | 'info';
  title: string;
  desc: string;
}

export interface ApproachStep {
  label: string;
  tone: 'serene' | 'accent';
  title: string;
  desc: string;
}

export interface FaqItem {
  question: string;
  answer: string;
}

export interface CtaVariantCopy {
  primary: string;
  note: string;
}

export const NAV_ITEMS = [
  { href: '#inicio', label: 'Inicio' },
  { href: '#sobre-mi', label: 'Sobre mí' },
  { href: '#enfoque', label: 'Enfoque TCC' },
  { href: '#faq', label: 'Preguntas' },
] as const satisfies readonly NavItem[];

export const HERO_CONTENT = {
  titleStart: 'Psicología para acompañar a ',
  titleHighlight: 'niños, adolescentes y sus familias.',
  mobileTitleStart: 'Psicología para acompañar a',
  mobileTitleHighlight: 'niños, adolescentes y familias.',
  description:
    'Atención presencial, con enfoque cognitivo-conductual y orientación clara para madres, padres y cuidadores.',
  mobileDescription: 'Acompañamiento con enfoque TCC para niños y adolescentes.',
  image: heroImage,
  imageAlt: 'Consultorio de psicología con una profesional trabajando con un niño',
  primaryHref: '#contacto',
  secondaryHref: '#enfoque',
  secondaryLabel: 'Conocer el método',
  defaultVariant: 'a',
} as const satisfies HeroContent;

export const CTA_VARIANTS = {
  a: {
    primary: 'Solicitar primera entrevista',
    note: 'Un primer encuentro para ordenar el motivo de consulta y definir el mejor paso. (No urgencias por este medio.)',
  },
  b: {
    primary: 'Consultar disponibilidad',
    note: 'Si no sabés por dónde empezar, escribime y lo vemos juntos. (No urgencias por este medio.)',
  },
  c: {
    primary: 'Pedir orientación inicial',
    note: 'Ideal si buscás pautas claras para casa y escuela, y un plan de trabajo. (No urgencias por este medio.)',
  },
} as const satisfies Record<CtaVariant, CtaVariantCopy>;

export const ABOUT_CONTENT = {
  eyebrow: 'Sobre mí',
  title: '¡Hola! Te damos la bienvenida',
  intro:
    'Soy licenciada en psicología y acompaño de forma presencial a niños, adolescentes y sus familias desde un enfoque cognitivo-conductual (TCC), con un espacio cálido, claro y con objetivos concretos.',
  details:
    'Mi trabajo busca que cada niño y/o adolescente pueda entender lo que le sucede y construir herramientas para el día a día. Ademas brindo acompañamiento a madres, padres y cuidadores con orientaciones prácticas para los diferentes contextos.',
  highlights: [
    {
      title: 'Atención presencial',
      desc: 'Un espacio de consulta pensado para niños, adolescentes y familias.',
    },
    {
      title: 'Orientación concreta para la familia',
      desc: 'Entrevistas y pautas claras para madres, padres y tutores durante el proceso.',
    },
    {
      title: 'Reintegros y documentación',
      desc: 'Factura para obra social o prepaga y acompañamiento con documentación cuando sea necesaria.',
    },
  ],
  credentials: 'M.N. 00000 | M.P. 00000',
  image: aboutImage,
  imageAlt: 'Psicóloga en su consultorio',
} as const satisfies AboutContent;

export const APPROACH_PILLARS = [
  {
    num: '1',
    color: 'serene',
    title: 'Gestión Emocional',
    desc: 'Validamos lo que sienten y aprendemos formas asertivas de expresarlo.',
  },
  {
    num: '2',
    color: 'accent',
    title: 'Herramientas',
    desc: 'Ejercicios prácticos y lúdicos para usar en casa y en la escuela.',
  },
  {
    num: '3',
    color: 'info',
    title: 'Equipo con Padres',
    desc: 'Trabajo en conjunto para conseguir una continuidad tanto en el consultorio como fuera de él.',
  },
] as const satisfies readonly ApproachPillar[];

export const APPROACH_STEPS = [
  {
    label: 'Paso 1',
    tone: 'serene',
    title: 'Entrevista a Padres',
    desc: 'Primera sesión sin el niño y/o adolescente. Conversaremos sobre el motivo de consulta, historia evolutiva y objetivos familiares.',
  },
  {
    label: 'Paso 2',
    tone: 'serene',
    title: 'Evaluación',
    desc: 'De 3 a 4 sesiones con el niño/a y/o adolescente para entablar un vínculo y evaluar su conducta.',
  },
  {
    label: 'Paso 3',
    tone: 'serene',
    title: 'Devolución',
    desc: 'Nos reunimos nuevamente con los padres para explicar lo observado y trazar el plan de tratamiento.',
  },
  {
    label: 'Paso 4',
    tone: 'accent',
    title: 'Tratamiento',
    desc: 'Sesiones semanales con el niño y/o adolescente, se brindarán reuniones bimestrales de orientación para padres.',
  },
] as const satisfies readonly ApproachStep[];

export const HOME_FAQS = [
  {
    question: '¿La atención es presencial?',
    answer:
      'Sí. Atiendo de forma presencial en el consultorio. El proceso se organiza según la edad del niño o adolescente y el motivo de consulta.',
  },
  {
    question: '¿Desde qué edad atendés?',
    answer:
      'Trabajo con niños y adolescentes a partir de los 4 o 5 años, según cada caso. Con niños más pequeños, el acompañamiento suele centrarse principalmente en la orientación a madres, padres o adultos responsables.',
  },
  {
    question: '¿Las sesiones son solo con el niño o también con la familia?',
    answer:
      'Depende de la edad y del motivo de consulta. La primera entrevista suele ser con madres, padres o adultos responsables. Después, el niño o adolescente suele tener su propio espacio de trabajo y, al mismo tiempo, mantenemos encuentros con la familia para acompañar el proceso y orientar lo que haga falta.',
  },
  {
    question: '¿La atención es particular o por obra social/prepaga?',
    answer:
      'La atención es particular, pero entrego factura para que puedas gestionar el reintegro en tu obra social o prepaga, según la cobertura de tu plan. Si te piden algún formulario, también puedo completarlo.',
  },
  {
    question: '¿Atendés a niños y adolescentes con CUD?',
    answer:
      'Sí. Trabajo con niños y adolescentes con Certificado Único de Discapacidad (CUD), cuento con experiencia en el área y con la documentación necesaria para este tipo de atención.',
  },
] as const satisfies readonly FaqItem[];

export const IMAGE_POLICY = {
  strategy: 'local-first',
  optimizedBy: 'astro:assets',
  fallbackDirectory: '/images/fallback',
} as const;

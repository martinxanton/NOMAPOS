import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export const APP_TIMEZONE = (import.meta.env.VITE_APP_TIMEZONE as string) || 'America/Lima';
export const APP_CURRENCY = (import.meta.env.VITE_APP_CURRENCY as string) || 'PEN';

/**
 * Formatea importes en soles peruanos (PEN).
 */
export function formatPEN(amount: number | string | null | undefined): string {
  const num = typeof amount === 'string' ? Number(amount) : (amount ?? 0);
  const safe = Number.isFinite(num) ? num : 0;
  return new Intl.NumberFormat('es-PE', {
    style: 'currency',
    currency: 'PEN',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(safe);
}

/**
 * Formatea timestamps UTC en zona horaria America/Lima.
 */
export function formatLimaDateTime(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('es-PE', {
    timeZone: APP_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

/**
 * Convierte un DNI (8-12 dígitos) en el identificador de correo interno de Supabase Auth,
 * o devuelve el correo tal cual si el usuario ingresó un email.
 */
export function resolveAuthEmail(identifier: string): string {
  const clean = identifier.trim().toLowerCase();
  if (/^[0-9]{8,12}$/.test(clean)) {
    return `${clean}@noma.app`;
  }
  return clean;
}

/**
 * Genera una clave de idempotencia única por operación cliente.
 */
export function createIdempotencyKey(prefix = 'op'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}:${crypto.randomUUID()}`;
  }
  return `${prefix}:${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

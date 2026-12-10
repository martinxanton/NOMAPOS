import { describe, expect, it } from 'vitest';
import { createIdempotencyKey, formatLimaDateTime, formatPEN, resolveAuthEmail } from '@/lib/format';

describe('format helpers', () => {
  it('resuelve DNI peruano a correo interno y respeta correos reales', () => {
    expect(resolveAuthEmail('72730416')).toBe('72730416@noma.app');
    expect(resolveAuthEmail(' 72849091 ')).toBe('72849091@noma.app');
    expect(resolveAuthEmail('Usuario@Empresa.pe')).toBe('usuario@empresa.pe');
  });

  it('formatea importes en PEN correctamente', () => {
    expect(formatPEN(5)).toContain('5.00');
    expect(formatPEN('1234.5')).toContain('1,234.50');
    expect(formatPEN(null)).toContain('0.00');
  });

  it('formatea fechas UTC en zona horaria America/Lima', () => {
    // 2026-12-09T15:00:00Z = 10:00 AM en America/Lima (UTC-5)
    const formatted = formatLimaDateTime('2026-12-09T15:00:00.000Z');
    expect(formatted).toContain('09/12/2026');
    expect(formatted).toContain('10:00');
  });

  it('genera claves de idempotencia únicas', () => {
    const k1 = createIdempotencyKey('pay');
    const k2 = createIdempotencyKey('pay');
    expect(k1.startsWith('pay:')).toBe(true);
    expect(k1).not.toBe(k2);
  });
});

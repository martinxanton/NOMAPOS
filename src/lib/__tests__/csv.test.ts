import { describe, expect, it } from 'vitest';
import { normalizeCompareText, parsePurchaseCsv } from '@/lib/csv';

describe('parsePurchaseCsv', () => {
  it('ignora la primera fila y parsea mínimo 3 columnas (nombre, unidades, costo)', () => {
    const csv = [
      'Nombre,Unidades,Costo',
      'Lego Batman,5,45.50',
      '"Audífonos, Pro",10,32',
    ].join('\n');

    const res = parsePurchaseCsv(csv);
    expect(res.errors).toHaveLength(0);
    expect(res.rows).toHaveLength(2);
    expect(res.rows[0]).toEqual({ rowNumber: 2, name: 'Lego Batman', quantity: 5, unitCost: 45.5, salePrice: undefined });
    expect(res.rows[1]).toEqual({ rowNumber: 3, name: 'Audífonos, Pro', quantity: 10, unitCost: 32, salePrice: undefined });
  });

  it('soporta punto y coma (Excel ES) y 4ta columna opcional de precio de venta', () => {
    const csv = 'nombre;unidades;costo;precio_venta\nMouse Gamer;4;25,50;60,00';
    const res = parsePurchaseCsv(csv);
    expect(res.errors).toHaveLength(0);
    expect(res.rows[0]).toEqual({
      rowNumber: 2,
      name: 'Mouse Gamer',
      quantity: 4,
      unitCost: 25.5,
      salePrice: 60,
    });
  });

  it('rechaza CSV con menos de 3 columnas o filas con datos inválidos', () => {
    const badHeader = parsePurchaseCsv('nombre,unidades\nProd,5');
    expect(badHeader.rows).toHaveLength(0);
    expect(badHeader.errors[0]).toContain('mínimo 3 columnas');

    const badRow = parsePurchaseCsv('nombre,unidades,costo\nProd A,0,10\nProd B,3,-5\nProd C,2,15');
    expect(badRow.rows).toHaveLength(1);
    expect(badRow.errors).toHaveLength(2);
  });

  it('normaliza textos ignorando tildes y mayúsculas', () => {
    expect(normalizeCompareText('  Audífonos   Inalámbricos ')).toBe('audifonos inalambricos');
  });
});

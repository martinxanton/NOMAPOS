import { describe, expect, it } from 'vitest';
import { calculatePurchaseLandedCosts, validateNegotiatedSalePrice } from '@/lib/landedCost';

describe('calculatePurchaseLandedCosts', () => {
  it('prorratea gastos adicionales (taxi, envío, comida) proporcionalmente al valor de cada línea', () => {
    const result = calculatePurchaseLandedCosts(
      [
        { quantity: 10, unitCost: 20 }, // 200 (80% del valor)
        { quantity: 5, unitCost: 10 },  // 50  (20% del valor)
      ],
      [
        { label: 'Taxi', amount: 15 },
        { label: 'Envío', amount: 25 },
        { label: 'Comida', amount: 10 },
      ] // Total gastos = 50
    );

    expect(result.itemsSubtotal).toBe(250);
    expect(result.additionalCostsTotal).toBe(50);
    expect(result.landedTotal).toBe(300);

    // Línea 1: 80% de 50 = 40 / 10 unid = +4.00 por unidad -> landed 24.00
    expect(result.lines[0].allocatedExtraUnitCost).toBe(4);
    expect(result.lines[0].landedUnitCost).toBe(24);

    // Línea 2: 20% de 50 = 10 / 5 unid = +2.00 por unidad -> landed 12.00
    expect(result.lines[1].allocatedExtraUnitCost).toBe(2);
    expect(result.lines[1].landedUnitCost).toBe(12);
  });

  it('prorratea por unidad cuando las líneas tienen costo 0', () => {
    const result = calculatePurchaseLandedCosts(
      [
        { quantity: 2, unitCost: 0 },
        { quantity: 3, unitCost: 0 },
      ],
      [{ label: 'Movilidad', amount: 25 }]
    );

    expect(result.itemsSubtotal).toBe(0);
    expect(result.additionalCostsTotal).toBe(25);
    expect(result.landedTotal).toBe(25);
    expect(result.lines[0].landedUnitCost).toBe(5);
    expect(result.lines[1].landedUnitCost).toBe(5);
  });

  it('mantiene el costo unitario intacto cuando no hay gastos adicionales', () => {
    const result = calculatePurchaseLandedCosts([{ quantity: 4, unitCost: 35.5 }], []);
    expect(result.additionalCostsTotal).toBe(0);
    expect(result.lines[0].allocatedExtraUnitCost).toBe(0);
    expect(result.lines[0].landedUnitCost).toBe(35.5);
  });
});

describe('validateNegotiatedSalePrice', () => {
  it('permite vender por debajo del precio de lista si cumple el mínimo con gastos', () => {
    const check = validateNegotiatedSalePrice(30, 45, 24);
    expect(check.valid).toBe(true);
    expect(check.isBelowListPrice).toBe(true);
    expect(check.minAllowedPrice).toBe(24);
  });

  it('permite vender exactamente al precio mínimo con gastos', () => {
    const check = validateNegotiatedSalePrice(24, 45, 24);
    expect(check.valid).toBe(true);
    expect(check.isBelowListPrice).toBe(true);
  });

  it('rechaza vender por debajo del costo mínimo con gastos adicionales', () => {
    const check = validateNegotiatedSalePrice(23.99, 45, 24);
    expect(check.valid).toBe(false);
    expect(check.reason).toContain('24.00');
  });

  it('marca isBelowListPrice = false cuando se vende al precio de lista o superior', () => {
    const check = validateNegotiatedSalePrice(45, 45, 24);
    expect(check.valid).toBe(true);
    expect(check.isBelowListPrice).toBe(false);
  });
});

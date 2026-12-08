'use strict';

/** Aritmética decimal exacta (Fase 13): la base de todos los cálculos de dinero. */
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeDecimal, sameDecimal, addDecimal, subtractDecimal, compareDecimal, multiplyDecimal, toUnits,
  divideDecimal,
} = require('../src/utils/decimal');

describe('Tarea 13.2 — aritmética decimal exacta', () => {
  it('suma y resta sin errores de punto flotante', () => {
    assert.equal(addDecimal('0.10', '0.20'), '0.30');
    assert.equal(addDecimal('25000000', '4750000.00'), '29750000.00');
    assert.equal(subtractDecimal('100.00', '100.01'), '-0.01');
    assert.equal(subtractDecimal('99999999999999.99', '0.01'), '99999999999999.98');
    assert.equal(addDecimal('-5', '5'), '0.00');
  });

  it('compara importes', () => {
    assert.equal(compareDecimal('10', '10.00'), 0);
    assert.equal(compareDecimal('10.01', '10'), 1);
    assert.equal(compareDecimal('-1', '0'), -1);
  });

  it('multiplica con redondeo a la mitad hacia afuera del cero', () => {
    assert.equal(multiplyDecimal('4500.00', '4012.500000'), '18056250.00');
    assert.equal(multiplyDecimal('0.01', '0.500000'), '0.01', '0.005 → 0.01');
    assert.equal(multiplyDecimal('0.01', '0.499999'), '0.00');
    assert.equal(multiplyDecimal('-0.01', '0.500000'), '-0.01');
    assert.equal(multiplyDecimal('1234567.89', '1.000000'), '1234567.89');
  });

  it('normaliza y rechaza formatos inválidos', () => {
    assert.equal(normalizeDecimal('-007.5', 2), '-7.50');
    assert.equal(normalizeDecimal('-0.00', 2), '0.00');
    assert.ok(sameDecimal('50000', '50000.00', 2));
    assert.throws(() => toUnits('1.000,50'), /inválido/);
  });

  it('divide con redondeo exacto (tasa implícita de un traslado)', () => {
    assert.equal(divideDecimal('395000', '100'), '3950.000000');
    assert.equal(divideDecimal('2', '3'), '0.666667');
    assert.equal(divideDecimal('1', '3'), '0.333333');
    assert.equal(divideDecimal('-10', '4', { resultScale: 2 }), '-2.50');
    assert.throws(() => divideDecimal('1', '0'), RangeError);
  });
});

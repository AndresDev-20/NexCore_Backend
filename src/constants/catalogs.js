'use strict';

/**
 * Catálogos iniciales aprobados para la Fase 5.
 * Los seeders los cargan para cada empresa; después cada empresa los ajusta.
 */

// personal (Fase 31): gastos personales del dueño (retiros), que no son gastos del negocio.
const CATEGORY_TYPES = ['income', 'expense', 'personal'];

const DEFAULT_CATEGORIES = {
  income: [
    'Desarrollo de software',
    'Mantenimientos',
    'Suscripciones',
    'Automatizaciones',
    'Servicios adicionales',
  ],
  expense: [
    'VPS',
    'Hosting',
    'Dominios',
    'Licencias',
    'Herramientas',
    'Publicidad',
    'Equipos',
    'Honorarios',
    'Servicios externos',
    'Transporte',
    'Otros gastos',
  ],
  personal: ['Transporte', 'Alimentación', 'Moto y vehículo', 'Compras personales', 'Salud', 'Hogar', 'Otros gastos personales'],
};

const PAYMENT_METHOD_TYPES = ['bank_transfer', 'cash', 'card', 'digital_wallet', 'online_payment', 'other'];

const DEFAULT_PAYMENT_METHODS = [
  { name: 'Transferencia bancaria', type: 'bank_transfer' },
  { name: 'Efectivo', type: 'cash' },
  { name: 'Tarjeta', type: 'card' },
  { name: 'PSE', type: 'online_payment' },
  { name: 'Nequi', type: 'digital_wallet' },
  { name: 'Daviplata', type: 'digital_wallet' },
];

module.exports = {
  CATEGORY_TYPES,
  DEFAULT_CATEGORIES,
  PAYMENT_METHOD_TYPES,
  DEFAULT_PAYMENT_METHODS,
};

'use strict';

// Введення чисел із комою або крапкою
function parseNumber(value) {
    const text = String(value).trim().replace(',', '.');

    if (!/^\d+(\.\d+)?$/.test(text)) {
        return NaN;
    }

    return Number(text);
}

function roundMoney(value) {
    const cents = value * 100;
    return Math.round(cents + Number.EPSILON * cents) / 100;
}

function checkRange(value, min, max, allowZero, message) {
    if (!Number.isFinite(value) || value < min || value > max) {
        throw new RangeError(message);
    }

    if (!allowZero && value === 0) {
        throw new RangeError(message);
    }
}

// Площа із запасом і кількість упаковок
function calculateArea(data) {
    const length = data.length;
    const width = data.width;
    const reserve = data.reserve;
    const price = data.price;
    let coverage = data.coverage;

    if (coverage === undefined) {
        coverage = null;
    }

    checkRange(length, 0, 1000000, false, 'Перевірте довжину.');
    checkRange(width, 0, 1000000, false, 'Перевірте ширину.');
    checkRange(reserve, 0, 100, true, 'Запас має бути від 0 до 100%.');
    checkRange(price, 0, 1000000, true, 'Перевірте ціну.');

    const baseArea = Number((length * width).toFixed(8));
    const neededArea = Number((baseArea * (1 + reserve / 100)).toFixed(8));
    let packages = null;
    let amount = neededArea;

    if (coverage !== null) {
        checkRange(coverage, 0, 1000000, false, 'Перевірте площу упаковки.');

        // Поправка до округлення, щоб не додати зайву упаковку
        const ratio = neededArea / coverage;
        const correction = 4 * Number.EPSILON * Math.max(1, ratio);
        packages = Math.ceil(ratio - correction);
        amount = Number((packages * coverage).toFixed(8));
    }

    if (amount <= 0 || amount * price > 1000000000000) {
        throw new RangeError('Розрахунок завеликий або замалий.');
    }

    if (packages !== null && !Number.isSafeInteger(packages)) {
        throw new RangeError('Перевірте площу упаковки.');
    }

    return {
        baseArea: baseArea,
        neededArea: neededArea,
        packages: packages,
        quantity: amount,
        price: price,
        total: roundMoney(amount * price),
        unit: 'м²'
    };
}

// Вартість за кількістю
function calculateQuantity(data) {
    const units = ['шт.', 'міш.', 'уп.', 'м', 'кг'];
    const wholeUnits = ['шт.', 'міш.', 'уп.'];

    checkRange(data.amount, 0, 1000000, false, 'Перевірте кількість.');
    checkRange(data.price, 0, 1000000, true, 'Перевірте ціну.');

    if (units.indexOf(data.unit) === -1) {
        throw new RangeError('Невідома одиниця виміру.');
    }

    if (wholeUnits.indexOf(data.unit) !== -1 && !Number.isInteger(data.amount)) {
        throw new RangeError('Для штук, мішків та упаковок потрібна ціла кількість.');
    }

    return {
        quantity: data.amount,
        price: data.price,
        total: roundMoney(data.amount * data.price),
        unit: data.unit
    };
}

// Загальна вартість кошторису
function calculateTotals(items, discount, delivery) {
    checkRange(discount, 0, 100, true, 'Знижка має бути від 0 до 100%.');
    checkRange(delivery, 0, 1000000, true, 'Перевірте вартість доставки.');

    let subtotal = 0;

    for (let i = 0; i < items.length; i++) {
        checkRange(items[i].total, 0, 1000000000000, true, 'Перевірте вартість позиції.');
        subtotal = subtotal + items[i].total;
    }

    subtotal = roundMoney(subtotal);
    const discountAmount = roundMoney(subtotal * discount / 100);
    let deliveryAmount = roundMoney(delivery);

    if (items.length === 0) {
        deliveryAmount = 0;
    }

    return {
        subtotal: subtotal,
        discountAmount: discountAmount,
        delivery: deliveryAmount,
        total: roundMoney(subtotal - discountAmount + deliveryAmount)
    };
}

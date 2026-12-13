(() => {
    'use strict';

    const get = (id) => document.getElementById(id);
    const tabs = Array.from(document.querySelectorAll('.workflow-tab'));
    const search = get('product-search');
    const suggestions = get('search-suggestions');
    const filters = get('category-filters');
    const catalog = get('product-grid');
    const sort = get('catalog-sort');
    const catalogLimit = 12;
    const draftsKey = 'keramika-estimate';
    const estimatesUrl = 'https://98.95.36.47/api/estimates';
    const priceLabels = {
        'шт.': 'Ціна за штуку', 'міш.': 'Ціна за мішок', 'уп.': 'Ціна за упаковку',
        'м': 'Ціна за метр', 'кг': 'Ціна за кілограм'
    };
    const form = get('material-form');
    const order = get('order-list');
    let products = [];
    let category = 'all';
    let showAll = false;
    let mode = 'area';
    let productId = null;
    let items = [];
    let saving = false;
    let editIndex = -1;
    let mobileStatusTimer;

    function make(tag, text = '', className = '') {
        const element = document.createElement(tag);
        element.textContent = text;
        element.className = className;
        return element;
    }

    function button(text, className) {
        const element = make('button', text, className);
        element.type = 'button';
        return element;
    }

    function number(value) {
        return value.toLocaleString('uk-UA', { maximumFractionDigits: 8 });
    }

    function money(value) {
        return value.toLocaleString('uk-UA', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2
        }) + ' грн';
    }

    // Ілюстрації обкладинки
    const scenes = document.querySelectorAll('.hero-scene');
    const sceneDots = document.querySelectorAll('.hero-dot');
    const sceneControls = get('hero-dots');
    const heroArt = sceneControls.closest('.hero-art');
    const materialName = get('hero-material-name');
    let activeScene = 0;
    let requestedScene = 0;

    async function showScene(index) {
        requestedScene = index;
        const next = scenes[index];
        if (next.hidden) {
            next.srcset = next.dataset.srcset;
            next.src = next.dataset.src;
            next.hidden = false;
        }

        try {
            await next.decode();
        } catch {
            return;
        }
        if (requestedScene !== index) return;

        scenes[activeScene].classList.remove('is-active');
        sceneDots[activeScene].classList.remove('is-active');
        activeScene = index;
        next.classList.add('is-active');
        sceneDots[index].classList.add('is-active');
        materialName.textContent = sceneDots[index].textContent.trim();
    }

    // Перемикання вкладок
    function openTab(id, focus = false) {
        tabs.forEach((tab) => {
            const active = tab.id === id + '-tab';
            tab.classList.toggle('is-active', active);
            get(tab.dataset.panel).hidden = !active;
        });
        if (id !== 'calculator' && location.hash === '#calculator') {
            history.replaceState(null, '', location.pathname + location.search);
        }
        suggestions.hidden = true;
        updateMobileEstimateVisibility();
        if (focus) {
            get(id + '-tab').focus();
        }
    }

    // Перехід за посиланням із бота або з обкладинки
    function openLinkedPanel() {
        if (location.hash === '#calculator') {
            openTab('calculator');
            get('calculator').scrollIntoView();
        } else if (location.hash === '#catalog-panel') {
            openTab('catalog');
            get('catalog-panel').scrollIntoView();
        }
    }

    // Пошук і фільтрація товарів
    function normalize(value) {
        return value.toLowerCase().replace(/[’']/g, '').replace(/[–—-]/g, ' ').trim();
    }

    function matchingProducts() {
        const words = normalize(search.value).split(/\s+/);
        const matches = products.filter((product) => (category === 'all' || product.category === category) &&
            words.every((word) => product.searchText.includes(word)));

        switch (sort.value) {
            case 'price-asc':
                return matches.sort((first, second) => first.price - second.price);
            case 'price-desc':
                return matches.sort((first, second) => second.price - first.price);
            case 'name':
                return matches.sort((first, second) => first.name.localeCompare(second.name, 'uk', { numeric: true }));
            default:
                return matches;
        }
    }

    // Картка товару
    function productCard(product, index) {
        const card = make('article', '', 'product-card');
        const media = make('div', '', 'product-media');
        const image = make('img');
        image.alt = product.name;
        image.width = 228;
        image.height = 228;
        image.decoding = 'async';
        image.loading = index < 2 ? 'eager' : 'lazy';
        image.addEventListener('error', () => { image.hidden = true; });
        image.src = product.image;
        media.append(image, make('span', product.categoryName, 'product-category'));

        const content = make('div', '', 'product-content');
        const footer = make('div', '', 'product-footer');
        const price = make('div', '', 'product-price');
        price.append(make('strong', number(product.price) + ' грн'), make('span', '/ ' + product.unit));

        const select = button('Розрахувати', 'product-select');
        select.dataset.product = product.id;
        select.append(make('span', ' ' + product.name, 'sr-only'));
        footer.append(price, select);
        content.append(make('span', 'KD-' + product.id, 'product-sku'),
            make('h3', product.name), make('p', product.description, 'product-spec'), footer);
        card.append(media, content);
        return card;
    }

    function renderCatalog() {
        const matches = matchingProducts();
        const visible = showAll ? matches : matches.slice(0, catalogLimit);
        catalog.replaceChildren(...visible.map(productCard));
        get('catalog-result-count').textContent = 'Показано ' + visible.length + ' із ' + matches.length;
        get('no-results').hidden = matches.length > 0;
        get('clear-search').hidden = !search.value;
        get('show-more').hidden = matches.length <= catalogLimit;
        get('show-more').textContent = showAll ? 'Згорнути каталог ↑' : 'Показати всі ' + matches.length + ' товарів ↓';
        filters.querySelectorAll('button').forEach((filter) => {
            filter.classList.toggle('is-active', filter.dataset.category === category);
        });
    }

    function renderSuggestions() {
        suggestions.replaceChildren();
        if (search.value.trim()) {
            matchingProducts().slice(0, 5).forEach((product) => {
                const option = button(product.name, 'suggestion');
                option.dataset.product = product.id;
                suggestions.append(option);
            });
        }
        suggestions.hidden = suggestions.children.length === 0;
    }

    function resetSearch() {
        search.value = '';
        showAll = false;
        renderCatalog();
        renderSuggestions();
        search.focus();
    }

    // Перевірка полів форми
    function showError(id, message = '') {
        get(id).setCustomValidity(message);
        get(id + '-error').textContent = message;
    }

    function readNumber(id, showErrors, options = {}) {
        const max = options.max || 1000000;
        const text = get(id).value.trim();
        const value = options.optional && !text ? null : parseNumber(text);
        const valid = value === null ||
            (Number.isFinite(value) && value >= 0 && value <= max && (options.allowZero || value > 0));
        let message = '';
        if (showErrors && !valid) {
            message = options.allowZero ? 'Введіть число від 0 до ' + number(max) + '.' :
                'Введіть число більше за 0 (до ' + number(max) + ').';
        }
        showError(id, message);
        return valid ? value : NaN;
    }

    function setMode(next) {
        mode = next;
        const area = mode === 'area';
        get('area-fields').hidden = !area;
        get('quantity-fields').hidden = area;
        get('preview-breakdown').hidden = !area;
        get('area-mode').classList.toggle('is-active', area);
        get('quantity-mode').classList.toggle('is-active', !area);
        get('mode-description').textContent = area ? 'Для матеріалів, які продаються за м².' :
            'Для матеріалів, які продаються за штуку, мішок, упаковку, метр або кілограм.';
        ['length', 'width', 'reserve', 'coverage', 'quantity', 'price'].forEach((id) => showError(id));
    }

    // Заповнення форми даними товару
    function startForm(name = '', source = {}, next = 'area', id = null) {
        form.reset();
        editIndex = -1;
        productId = id;
        setMode(next);
        get('material-name').value = name;
        showError('material-name');
        get('add-button').textContent = 'Додати до кошторису';
        get('cancel-edit').hidden = true;
        get('go-to-estimate').hidden = true;

        const fields = ['length', 'width', 'reserve', 'coverage', 'price', 'unit'];
        fields.forEach((field) => {
            if (source[field] != null) {
                get(field).value = source[field];
            }
        });
        if (source.amount != null) {
            get('quantity').value = source.amount;
        }

        openTab('calculator');
        preview();
        get(name ? (mode === 'area' ? 'length' : 'quantity') : 'material-name').focus();
    }

    function chooseProduct(id) {
        const product = products.find((entry) => entry.id === id);
        if (product) {
            const area = product.unit === 'м²';
            const source = { price: product.price };
            if (!area) {
                source.unit = product.unit;
            }
            startForm(product.name, source, area ? 'area' : 'quantity', id);
        }
    }

    // Розрахунок позиції
    function readMaterial(showErrors) {
        const name = get('material-name').value.trim();
        const price = readNumber('price', showErrors, { allowZero: true });
        let source;

        showError('material-name', showErrors && !name ? 'Введіть назву матеріалу.' : '');
        if (mode === 'area') {
            source = {
                length: readNumber('length', showErrors),
                width: readNumber('width', showErrors),
                reserve: readNumber('reserve', showErrors, { max: 100, allowZero: true }),
                coverage: readNumber('coverage', showErrors, { optional: true }),
                price
            };
        } else {
            const unit = get('unit').value;
            const amount = readNumber('quantity', showErrors);
            const requiresWhole = ['шт.', 'міш.', 'уп.'].includes(unit);
            if (Number.isFinite(amount) && requiresWhole && !Number.isInteger(amount)) {
                showError('quantity', showErrors ? 'Введіть цілу кількість.' : '');
                return null;
            }
            source = { amount, unit, price };
        }

        if (showErrors && (!name || !Number.isFinite(price))) {
            return null;
        }

        const calculation = { ...source, price: Number.isFinite(price) ? price : 0 };
        try {
            const result = mode === 'area' ? calculateArea(calculation) : calculateQuantity(calculation);
            return { name, mode, source, result, productId };
        } catch {
            return null;
        }
    }

    function preview(showErrors = false) {
        const message = get('form-message');
        message.textContent = '';
        message.classList.remove('error');
        get('price-label').textContent = mode === 'area' ? 'Ціна за м²' : priceLabels[get('unit').value];
        const material = readMaterial(showErrors);
        const result = material && material.result;
        const hasPackages = result && result.packages != null;

        get('base-result').textContent = result && mode === 'area' ? number(result.baseArea) + ' м²' : '—';
        get('need-result').textContent = result && mode === 'area' ? number(result.neededArea) + ' м²' : '—';
        get('pack-result').textContent = hasPackages ? number(result.packages) + ' уп.' : '—';
        get('purchase-result').textContent = result ? number(result.quantity) + ' ' + result.unit : '—';
        get('line-total').textContent = result && Number.isFinite(material.source.price) ? money(result.total) : '—';
        return material;
    }

    function itemDetails(item) {
        const result = item.result;
        let text = number(result.quantity) + ' ' + result.unit + ' × ' + money(result.price);
        if (item.mode === 'area' && result.packages !== null) {
            text += ' · ' + number(result.packages) + ' уп.';
        }
        return text;
    }

    function updateMobileEstimateVisibility() {
        const visible = items.length > 0 && get('order').hidden;
        get('mobile-estimate').hidden = !visible;
        document.documentElement.classList.toggle('has-mobile-estimate', visible);
    }

    // Коротке підтвердження в мобільному кошторисі
    function showMobileEstimateStatus(message) {
        const status = get('mobile-estimate-status');
        clearTimeout(mobileStatusTimer);
        status.textContent = message;
        if (message) {
            mobileStatusTimer = setTimeout(() => { status.textContent = ''; }, 4000);
        }
    }

    // Підсумок зі знижкою та доставкою
    function summary() {
        const discount = readNumber('discount', true, { max: 100, allowZero: true });
        const delivery = readNumber('delivery', true, { allowZero: true });
        const valid = Number.isFinite(discount) && Number.isFinite(delivery);
        const results = items.map((item) => item.result);
        const totals = valid ? calculateTotals(results, discount, delivery) : calculateTotals(results, 0, 0);
        get('subtotal').textContent = money(totals.subtotal);
        get('discount-total').textContent = valid ? money(0 - totals.discountAmount) : '—';
        const formattedTotal = valid ? money(totals.total) : '—';
        get('grand-total').textContent = formattedTotal;
        get('mobile-estimate-total').textContent = formattedTotal;
        get('mobile-estimate-count').textContent = 'Позицій: ' + items.length;
        updateMobileEstimateVisibility();
        get('print-button').disabled = !valid || !items.length;
        get('telegram-button').disabled = saving || !valid || !items.length;
        return valid ? totals : null;
    }

    // Чернетка зберігається в поточній вкладці
    function saveDraft() {
        get('telegram-status').textContent = '';
        try {
            if (items.length) {
                sessionStorage.setItem(draftsKey, JSON.stringify({
                    name: get('project-name').value,
                    discount: get('discount').value,
                    delivery: get('delivery').value,
                    items
                }));
            } else {
                sessionStorage.removeItem(draftsKey);
            }
        } catch {
            // Без доступу до сховища кошторис працює до оновлення сторінки.
        }
    }

    // Збереження кошторису для Telegram
    async function saveToTelegram() {
        const totals = summary();
        const telegram = get('telegram-button');
        const status = get('telegram-status');
        if (!totals || !items.length || saving) return;
        saving = true;
        telegram.disabled = true;
        status.textContent = 'Зберігаємо кошторис…';
        try {
            const response = await fetch(estimatesUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: get('project-name').value.trim(),
                    discount: parseNumber(get('discount').value),
                    delivery: totals.delivery,
                    total: totals.total,
                    items
                })
            });
            if (response.status === 400 || response.status === 413) {
                status.textContent = 'Перевірте суми й кількість матеріалів або розділіть великий кошторис.';
                return;
            }
            if (!response.ok) throw new Error('Кошторис не збережено');
            const data = await response.json();
            if (!status.textContent) return;
            const url = new URL(data.url);
            if (url.origin !== 'https://t.me' || url.pathname.toLowerCase() !== '/keramikadtkoshtorysbot') {
                status.textContent = 'Не вдалося відкрити бота «Кераміка-ДТ».';
                return;
            }
            status.textContent = 'Кошторис збережено. У Telegram натисніть Start.';
            window.location.assign(url.href);
        } catch {
            if (status.textContent) status.textContent = 'Telegram зараз недоступний. Кошторис можна зберегти як PDF.';
        } finally {
            saving = false;
            summary();
        }
    }

    // Відновлення кошторису з посилання
    async function restoreEstimate() {
        const code = new URLSearchParams(window.location.search).get('estimate');
        const status = get('telegram-status');
        try {
            let data;
            if (code) {
                if (!/^[A-Za-z0-9_-]{24}$/.test(code)) throw new Error('Некоректний код');
                const response = await fetch(estimatesUrl + '/' + code);
                if (!response.ok) throw new Error('Кошторис не знайдено');
                data = await response.json();
            } else {
                const draft = sessionStorage.getItem(draftsKey);
                if (!draft) return;
                data = JSON.parse(draft);
            }
            const restored = data.items.map((item) => {
                const result = item.mode === 'area' ? calculateArea(item.source) : calculateQuantity(item.source);
                return { ...item, result };
            });
            if (items.length) return;
            items = restored;
            get('project-name').value = data.name;
            get('discount').value = data.discount;
            get('delivery').value = data.delivery;
            renderEstimate();
            if (code) {
                history.replaceState(null, '', location.pathname);
                saveDraft();
                openTab('estimate');
                status.textContent = 'Кошторис відкрито. Позиції можна редагувати.';
            }
        } catch {
            if (code) status.textContent = 'Не вдалося відкрити збережений кошторис.';
        }
    }

    // Позиції кошторису
    function renderEstimate() {
        order.replaceChildren();
        items.forEach((item, index) => {
            const row = make('li', '', 'order-item');
            const content = make('div');
            const edit = button('Редагувати', 'edit-item');
            edit.dataset.edit = index;
            edit.append(make('span', ' ' + item.name + ', позиція ' + (index + 1), 'sr-only'));
            content.append(make('strong', item.name, 'item-name'),
                make('span', itemDetails(item), 'item-detail'), edit);
            const remove = button('×', 'remove-button');
            remove.dataset.remove = index;
            remove.append(make('span', ' Видалити ' + item.name + ', позиція ' + (index + 1), 'sr-only'));
            row.append(make('span', String(index + 1), 'item-number'), content,
                make('span', money(item.result.total), 'item-price'), remove);
            order.append(row);
        });
        ['order-count', 'estimate-tab-count'].forEach((id) => { get(id).textContent = items.length; });
        get('summary-count').textContent = '(' + items.length + ')';
        get('empty-state').hidden = items.length > 0;
        get('clear-button').hidden = !items.length && !get('project-name').value;
        get('add-another').hidden = !items.length;
        summary();
    }

    // Таблиця для друку
    function preparePrint() {
        const totals = summary();
        const rows = get('print-items');
        rows.replaceChildren();
        const ready = totals !== null && items.length > 0;
        get('print-sheet').classList.toggle('is-empty', !ready);
        get('print-project').textContent = get('project-name').value.trim();
        get('print-date').textContent = ready ? new Date().toLocaleDateString('uk-UA') :
            'Додайте матеріали та перевірте знижку й доставку.';
        if (!ready) {
            return false;
        }
        items.forEach((item, index) => {
            const row = make('tr');
            const name = make('td', item.name);
            if (item.productId) name.append(make('small', 'KD-' + item.productId));
            row.append(make('td', String(index + 1)), name,
                make('td', itemDetails(item)), make('td', money(item.result.total)));
            rows.append(row);
        });
        get('print-subtotal').textContent = money(totals.subtotal);
        get('print-discount').textContent = money(0 - totals.discountAmount);
        get('print-delivery').textContent = money(totals.delivery);
        get('print-total').textContent = money(totals.total);
        return true;
    }

    // Завантаження товарів і категорій
    async function loadProducts() {
        const status = get('catalog-result-count');
        const retry = get('retry-catalog');
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6000);
        retry.hidden = true;
        status.textContent = 'Завантаження каталогу…';

        try {
            const response = await fetch('assets/data/products.json', { signal: controller.signal });
            if (!response.ok) throw new Error('Каталог недоступний');
            const data = await response.json();
            if (!Array.isArray(data)) throw new Error('Очікується список товарів');
            products = data.map((product) => ({
                ...product,
                searchText: normalize(product.name + ' ' + product.categoryName + ' KD-' + product.id + ' ' + product.keywords)
            }));
        } catch {
            status.textContent = 'Не вдалося завантажити каталог.';
            retry.hidden = false;
            return;
        } finally {
            clearTimeout(timer);
        }

        const categories = [
            ['all', 'Усі'], ['paving', 'Бруківка'], ['curb', 'Бордюри'], ['brick', 'Цегла'],
            ['block', 'Газоблоки'], ['mix', 'Суміші'], ['binder', 'Цемент і гіпс'], ['insulation', 'Утеплення']
        ];
        filters.replaceChildren();
        categories.forEach(([id, label]) => {
            const filter = button(label, 'category-button');
            filter.dataset.category = id;
            filters.append(filter);
        });
        search.disabled = false;
        sort.disabled = false;
        get('catalog-count').textContent = products.length;
        get('catalog-count').hidden = false;
        renderCatalog();
    }

    get('retry-catalog').addEventListener('click', loadProducts);

    tabs.forEach((tab, index) => {
        tab.addEventListener('click', () => openTab(tab.id.replace('-tab', '')));
        tab.addEventListener('keydown', (event) => {
            if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) {
                return;
            }
            event.preventDefault();
            let next = (index + (event.key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length;
            if (event.key === 'Home') next = 0;
            if (event.key === 'End') next = tabs.length - 1;
            openTab(tabs[next].id.replace('-tab', ''), true);
        });
    });

    search.addEventListener('input', () => {
        showAll = false;
        renderCatalog();
        renderSuggestions();
    });
    search.addEventListener('focus', renderSuggestions);
    search.addEventListener('keydown', (event) => {
        const first = suggestions.querySelector('button');
        if (!suggestions.hidden && first && event.key === 'Enter') {
            event.preventDefault();
            chooseProduct(first.dataset.product);
        }
        if (!suggestions.hidden && first && event.key === 'ArrowDown') {
            event.preventDefault();
            first.focus();
        }
    });
    get('catalog-panel').addEventListener('click', (event) => {
        const target = event.target.closest('button');
        if (target && target.dataset.product) {
            chooseProduct(target.dataset.product);
        }
    });
    const searchWrap = search.closest('.search-wrap');
    searchWrap.addEventListener('focusout', (event) => {
        if (!searchWrap.contains(event.relatedTarget)) {
            suggestions.hidden = true;
        }
    });
    searchWrap.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !suggestions.hidden) {
            search.focus();
            suggestions.hidden = true;
        }
    });
    filters.addEventListener('click', (event) => {
        const filter = event.target.closest('button');
        if (filter) {
            category = filter.dataset.category;
            showAll = false;
            renderCatalog();
            suggestions.hidden = true;
        }
    });
    sort.addEventListener('change', () => {
        renderCatalog();
        suggestions.hidden = true;
    });
    get('clear-search').addEventListener('click', resetSearch);
    get('reset-filters').addEventListener('click', () => {
        category = 'all';
        sort.value = 'default';
        resetSearch();
    });
    get('show-more').addEventListener('click', () => {
        showAll = !showAll;
        renderCatalog();
    });
    get('custom-material').addEventListener('click', () => startForm());
    get('hero-catalog').addEventListener('click', () => openTab('catalog'));
    get('example-button').addEventListener('click', () => startForm('Бруківка — приклад', {
        length: 5, width: 4, reserve: 5, coverage: 1.5, price: 600
    }));
    ['empty-catalog', 'add-another'].forEach((id) => {
        get(id).addEventListener('click', () => openTab('catalog', true));
    });
    ['summary-estimate', 'go-to-estimate', 'mobile-estimate-open'].forEach((id) => {
        get(id).addEventListener('click', () => openTab('estimate', true));
    });
    ['area', 'quantity'].forEach((next) => {
        get(next + '-mode').addEventListener('click', () => {
            if (next !== mode) {
                productId = null;
                get('price').value = '';
                setMode(next);
                preview();
            }
        });
    });
    form.addEventListener('input', (event) => {
        if (event.target.id === 'material-name' || event.target.id === 'unit') {
            productId = null;
        }
        preview();
    });
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        const item = preview(true);
        const message = get('form-message');
        if (!item) {
            message.textContent = 'Перевірте введені дані.';
            message.classList.add('error');
            const invalid = form.querySelector('input:invalid');
            if (invalid) invalid.focus();
            return;
        }
        const isEdit = editIndex >= 0;
        if (isEdit) {
            items[editIndex] = item;
            get('add-button').textContent = 'Додати до кошторису';
            get('cancel-edit').hidden = true;
            message.textContent = 'Позицію оновлено.';
            editIndex = -1;
        } else {
            items.push(item);
            message.textContent = 'Матеріал додано до кошторису.';
        }
        renderEstimate();
        saveDraft();
        showMobileEstimateStatus((isEdit ? 'Оновлено: ' : 'Додано: ') + item.name);
        get('go-to-estimate').hidden = false;
    });
    get('cancel-edit').addEventListener('click', () => {
        startForm();
        openTab('estimate', true);
    });
    // Редагування та видалення позицій
    order.addEventListener('click', (event) => {
        const target = event.target.closest('button');
        if (!target) return;
        if (target.dataset.edit !== undefined) {
            const index = Number(target.dataset.edit);
            const item = items[index];
            startForm(item.name, item.source, item.mode, item.productId);
            editIndex = index;
            get('add-button').textContent = 'Зберегти зміни';
            get('cancel-edit').hidden = false;
        }
        if (target.dataset.remove !== undefined) {
            const index = Number(target.dataset.remove);
            const scrollTop = window.scrollY;
            items.splice(index, 1);
            editIndex = -1;
            get('add-button').textContent = 'Додати до кошторису';
            get('cancel-edit').hidden = true;
            renderEstimate();
            saveDraft();
            showMobileEstimateStatus('');

            // Після видалення фокус лишається біля сусідньої позиції.
            const buttons = order.querySelectorAll('.remove-button');
            const next = buttons[Math.min(index, buttons.length - 1)] || get('empty-catalog');
            next.focus({ preventScroll: true });
            window.scrollTo({ top: scrollTop, behavior: 'instant' });
        }
    });
    get('clear-button').addEventListener('click', () => {
        items = [];
        editIndex = -1;
        form.reset();
        productId = null;
        setMode('area');
        preview();
        get('add-button').textContent = 'Додати до кошторису';
        get('cancel-edit').hidden = true;
        get('go-to-estimate').hidden = true;
        ['discount', 'delivery'].forEach((id) => { get(id).value = '0'; });
        get('project-name').value = '';
        renderEstimate();
        saveDraft();
        showMobileEstimateStatus('');
        get('estimate-tab').focus();
    });
    ['discount', 'delivery'].forEach((id) => {
        get(id).addEventListener('input', () => {
            summary();
            saveDraft();
        });
    });
    get('project-name').addEventListener('input', () => {
        saveDraft();
        get('clear-button').hidden = !items.length && !get('project-name').value;
    });
    get('print-button').addEventListener('click', () => {
        if (preparePrint()) window.print();
    });
    get('telegram-button').addEventListener('click', saveToTelegram);
    window.addEventListener('beforeprint', preparePrint);

    // Повернення нагору
    const topButton = get('back-to-top');
    function updateTopButton() {
        topButton.hidden = window.scrollY < 440;
    }

    topButton.addEventListener('click', () => {
        document.querySelector('.brand').focus({ preventScroll: true });
        window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    window.addEventListener('scroll', updateTopButton, { passive: true });
    updateTopButton();

    sceneDots.forEach((dot, index) => {
        dot.addEventListener('click', () => showScene(index));
    });
    sceneControls.hidden = false;
    window.setInterval(() => {
        const art = heroArt.getBoundingClientRect();
        if (document.hidden || art.bottom <= 0 || art.top >= window.innerHeight || heroArt.matches(':hover, :focus-within')) return;
        showScene((requestedScene + 1) % scenes.length);
    }, 6500);

    loadProducts();
    renderEstimate();
    setMode('area');
    preview();
    openLinkedPanel();
    window.addEventListener('hashchange', openLinkedPanel);
    restoreEstimate();
})();

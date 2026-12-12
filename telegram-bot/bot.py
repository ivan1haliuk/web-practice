"""Кераміка-ДТ. Кошториси будівельних матеріалів.

Запуск на ПК (Python 3.11 або новіший, без додаткових пакетів):
1. Розпакуйте весь проєкт. Запустіть telegram-bot/bot.py.
2. Введіть токен свого бота у терміналі. Введення приховане.
3. Відкрийте адресу з консолі. Для зупинки натисніть Ctrl+C.

Сайт: index.html, стилі в assets/css, каталог в assets/data/products.json.
Розрахунки виконує calculator.js, інтерфейсом керує main.js.
Сервер приймає кошториси та зберігає їх у SQLite. Для перегляду
в Telegram виберіть матеріал, додайте в кошторис, натисніть
«Зберегти в Telegram» і Start. Посилання на кошторис є приватним.
Для одного токена має працювати лише один екземпляр бота.
На сервері токен задається у TELEGRAM_BOT_TOKEN, шлях до бази –
в ESTIMATES_DB. Для публічних посилань додайте --site-url https://ваш-сайт/.
Кнопка «Сума в євро» отримує курс НБУ на поточну дату.
"""

import argparse
import getpass
import json
import math
import os
import re
import secrets
import sqlite3
import time
from html import escape
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock, Thread
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import Request, urlopen


FOLDER = Path(__file__).resolve().parent
SITE = FOLDER.parent
if (SITE / "web-practice" / "index.html").is_file():
    SITE = SITE / "web-practice"
BOT_NAME = "KeramikaDTKoshtorysBot"
CONTACT_URL = "https://keramika.if.ua/index.php?route=information/contact"
TOPICS = {
    "stock": "Наявність",
    "price": "Актуальна ціна",
    "discount": "Знижка",
}
ANSWERS = {
    "stock": "Менеджер перевіряє, чи є всі позиції в потрібній кількості.",
    "price": "Менеджер звіряє актуальну ціну кожної позиції та доставку.",
    "discount": "Менеджер уточнює, які знижки діють для цього обсягу.",
}


# Збереження та прив'язка кошторисів
class Estimates:
    def __init__(self, path):
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.lock = Lock()
        self.renaming = {}
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS estimates (
                id INTEGER PRIMARY KEY,
                code TEXT UNIQUE NOT NULL,
                owner INTEGER,
                data TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS requests (
                id INTEGER PRIMARY KEY,
                estimate_id INTEGER NOT NULL REFERENCES estimates (id),
                topic TEXT NOT NULL,
                UNIQUE (estimate_id, topic)
            );
        """)

    def save(self, data):
        code = secrets.token_urlsafe(18)
        with self.lock, self.db:
            self.db.execute(
                "INSERT INTO estimates (code, data) VALUES (?, ?)",
                (code, json.dumps(data, ensure_ascii=False, allow_nan=False)),
            )
        return code

    def read(self, code):
        with self.lock:
            return self.db.execute("SELECT * FROM estimates WHERE code = ?", (code,)).fetchone()

    def claim(self, code, owner):
        with self.lock, self.db:
            return self.db.execute(
                """UPDATE estimates SET owner = ?
                WHERE code = ? AND (owner IS NULL OR owner = ?) RETURNING *""",
                (owner, code, owner),
            ).fetchone()

    def rename(self, code, owner, name):
        with self.lock, self.db:
            row = self.db.execute(
                "SELECT data FROM estimates WHERE code = ? AND owner = ?", (code, owner)
            ).fetchone()
            if not row:
                return False
            data = json.loads(row["data"])
            data["name"] = name
            self.db.execute("UPDATE estimates SET data = ? WHERE code = ?",
                            (json.dumps(data, ensure_ascii=False), code))
            return True

    def history(self, owner):
        with self.lock:
            return self.db.execute(
                "SELECT * FROM estimates WHERE owner = ? ORDER BY id DESC LIMIT 10", (owner,)
            ).fetchall()

    def delete(self, code, owner):
        with self.lock, self.db:
            row = self.db.execute(
                "SELECT id FROM estimates WHERE code = ? AND owner = ?", (code, owner)
            ).fetchone()
            if not row:
                return False
            self.db.execute("DELETE FROM requests WHERE estimate_id = ?", (row["id"],))
            self.db.execute("DELETE FROM estimates WHERE id = ?", (row["id"],))
            return True

    def add_request(self, code, owner, topic):
        with self.lock, self.db:
            row = self.db.execute(
                "SELECT id FROM estimates WHERE code = ? AND owner = ?", (code, owner)
            ).fetchone()
            if not row:
                return None
            self.db.execute(
                "INSERT OR IGNORE INTO requests (estimate_id, topic) VALUES (?, ?)", (row["id"], topic)
            )
            return self.db.execute(
                "SELECT id FROM requests WHERE estimate_id = ? AND topic = ?", (row["id"], topic)
            ).fetchone()["id"]


def number_in(value, maximum):
    return type(value) in (float, int) and 0 <= value <= maximum and math.isfinite(value)


# Перевірка суми в копійках
def cents(value):
    amount = value * 100
    return math.floor(amount + amount * math.ulp(1.0) + 0.5)


def valid_estimate(data):
    if not isinstance(data, dict):
        return False
    name = data.get("name")
    items = data.get("items")
    if not isinstance(name, str) or len(name) > 80 or not isinstance(items, list) or not items:
        return False
    if not number_in(data.get("discount"), 100) or not number_in(data.get("delivery"), 1_000_000):
        return False
    if not number_in(data.get("total"), 1_000_000_000_000_000):
        return False
    subtotal = 0
    for item in items:
        if not isinstance(item, dict) or item.get("mode") not in ("area", "quantity"):
            return False
        title = item.get("name")
        source = item.get("source")
        result = item.get("result")
        if not isinstance(title, str) or not title.strip() or len(title) > 100:
            return False
        if not isinstance(source, dict) or not isinstance(result, dict):
            return False
        if item.get("productId") is not None and not re.fullmatch(r"\d{1,12}", str(item["productId"])):
            return False
        if not number_in(result.get("quantity"), 10_000_000_000_000) or result["quantity"] <= 0:
            return False
        if result.get("unit") not in ("м²", "шт.", "міш.", "уп.", "м", "кг"):
            return False
        packages = result.get("packages")
        if packages is not None and (type(packages) is not int or packages < 1):
            return False
        if not number_in(source.get("price"), 1_000_000):
            return False
        if item["mode"] == "area":
            if any(not number_in(source.get(key), 1_000_000) or source[key] == 0 for key in ("length", "width")):
                return False
            if not number_in(source.get("reserve"), 100):
                return False
            coverage = source.get("coverage")
            if coverage is not None and (not number_in(coverage, 1_000_000) or coverage == 0):
                return False
        elif not number_in(source.get("amount"), 1_000_000) or source["amount"] == 0:
            return False
        elif source.get("unit") not in ("шт.", "міш.", "уп.", "м", "кг"):
            return False
        if item["mode"] == "area":
            area = round(source["length"] * source["width"], 8)
            quantity = round(area * (1 + source["reserve"] / 100), 8)
            if coverage is not None:
                ratio = quantity / coverage
                if not math.isfinite(ratio) or ratio > 9_007_199_254_740_991:
                    return False
                count = math.ceil(ratio - 4 * math.ulp(1.0) * max(1, ratio))
                if count != packages:
                    return False
                quantity = round(count * coverage, 8)
            elif packages is not None:
                return False
            unit = "м²"
        else:
            unit = source["unit"]
            quantity = source["amount"]
            if packages is not None or (unit in ("шт.", "міш.", "уп.") and quantity % 1):
                return False

        if quantity <= 0 or result["unit"] != unit or abs(result["quantity"] - quantity) > 0.00000001:
            return False
        line = cents(quantity * source["price"])
        if line > 100_000_000_000_000 or result.get("total") != line / 100:
            return False
        if result.get("price") != source["price"]:
            return False
        subtotal += line
    discount = cents(subtotal / 100 * data["discount"] / 100)
    return data["total"] == (subtotal - discount + cents(data["delivery"])) / 100


# Сайт і передача кошторисів
def create_server(store, port, username):
    class SiteHandler(SimpleHTTPRequestHandler):
        def __init__(self, *args):
            super().__init__(*args, directory=str(SITE))

        def log_message(self, _format, *_args):
            pass

        # Локальний сервер відкриває лише файли сайту.
        def send_head(self):
            path = Path(self.translate_path(self.path)).resolve()
            index = SITE / "index.html"
            if path == SITE:
                path = index.resolve()
            assets = SITE / "assets"
            if not path.is_file() or (path != index and not path.is_relative_to(assets)):
                self.send_error(404)
                return None
            return super().send_head()

        def end_headers(self):
            self.send_header("Referrer-Policy", "no-referrer")
            super().end_headers()

        def send_json(self, status, data):
            body = json.dumps(data, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            path = urlsplit(self.path).path
            match = re.fullmatch(r"/api/estimates/([A-Za-z0-9_-]{24})", path)
            if match:
                row = store.read(match[1])
                if row:
                    self.send_json(200, json.loads(row["data"]))
                else:
                    self.send_json(404, {"error": "Кошторис не знайдено."})
                return
            super().do_GET()

        def do_POST(self):
            if self.path != "/api/estimates":
                self.send_error(404)
                return
            if self.headers.get_content_type() != "application/json":
                self.send_json(415, {"error": "Очікується JSON."})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 131_072:
                    raise ValueError()
                data = json.loads(self.rfile.read(length))
                if not valid_estimate(data):
                    raise ValueError()
                code = store.save(data)
            except (ValueError, OverflowError, RecursionError, TypeError):
                self.send_json(400, {"error": "Перевірте дані кошторису."})
                return
            self.send_json(201, {"url": f"https://t.me/{username}?start={code}"})

    return ThreadingHTTPServer(("127.0.0.1", port), SiteHandler)


# Повідомлення і кнопки Telegram
def telegram_request(token, method, data=None):
    request = Request(
        f"https://api.telegram.org/bot{token}/{method}",
        data=json.dumps(data or {}).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urlopen(request, timeout=35) as response:
        result = json.load(response)
    if not result.get("ok"):
        raise ValueError("Telegram не прийняв запит.")
    return result["result"]


# Перерахунок за офіційним курсом НБУ
def euro_total(amount):
    date = time.strftime("%Y%m%d")
    url = f"https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?valcode=EUR&date={date}&json"
    try:
        with urlopen(url, timeout=4) as response:
            currency = json.load(response)[0]
        rate = currency["rate"]
        if currency["cc"] != "EUR" or not number_in(rate, 1000000) or not rate or not isinstance(currency.get("exchangedate"), str):
            raise ValueError()
        return (f"Орієнтовно <b>{format_amount(amount / rate)} €</b>\n"
                f"Курс НБУ на {escape(currency['exchangedate'])} – {rate} грн за 1 €.")
    except (OSError, ValueError, TypeError, KeyError, IndexError):
        return "Курс НБУ тимчасово недоступний. Сума в гривнях залишається без змін."


def row_button(text, callback):
    return [{"text": text, "callback_data": callback}]


def format_amount(value):
    return f"{value:,.2f}".replace(",", " ").replace(".", ",")


MENU = [
    ["🧮 Калькулятор", "🧾 Мої кошториси"],
    ["ℹ️ Як користуватися", "📍 Контакти"],
    ["💬 Зв’язок із менеджером"],
]
CANCEL = "✕ Скасувати"
KEYBOARD = {
    "keyboard": [[{"text": label} for label in row] for row in MENU],
    "resize_keyboard": True,
    "is_persistent": True,
}
CONTACT_KEYBOARD = {
    "keyboard": [[{"text": "📱 Поділитися номером", "request_contact": True}, {"text": CANCEL}]],
    "resize_keyboard": True,
    "is_persistent": True,
}
ACTIONS = {
    MENU[0][0]: "calculator", "/calculator": "calculator",
    MENU[0][1]: "history", "/estimates": "history",
    MENU[1][0]: "help", "/help": "help",
    MENU[1][1]: "contacts", "/contacts": "contacts",
    MENU[2][0]: "manager", "/manager": "manager",
}
COMMANDS = [
    {"command": "start", "description": "Почати"},
    {"command": "calculator", "description": "Відкрити калькулятор"},
    {"command": "estimates", "description": "Мої кошториси"},
    {"command": "help", "description": "Як користуватися"},
    {"command": "contacts", "description": "Контакти магазину"},
    {"command": "manager", "description": "Зв’язок із менеджером"},
]
BACK_TO_HISTORY = row_button("← До моїх кошторисів", "history")


def estimate_number(row):
    return f"KD-{row['id']:04d}"


def greeting(hour):
    if 5 <= hour < 12:
        return "Доброго ранку"
    if 12 <= hour < 18:
        return "Добрий день"
    if 18 <= hour < 23:
        return "Добрий вечір"
    return "Вітаємо"


def send_card(send, row, site_url, saved=False):
    data = json.loads(row["data"])
    name = escape(data["name"].strip() or "Кошторис матеріалів")
    text = (
        f"🧾 <b>{name}</b>\n"
        f"№ {estimate_number(row)} · Позицій: {len(data['items'])}\n"
        f"Разом: <b>{format_amount(data['total'])} грн</b>\n\n"
        "Ціни орієнтовні. Наявність і остаточну вартість уточнюйте в магазині."
    )
    code = row["code"]
    if site_url.startswith("https://"):
        open_button = [{"text": "↗ Відкрити на сайті", "url": f"{site_url}?estimate={quote(code)}"}]
    else:
        open_button = row_button("↗ Відкрити на сайті", "open:" + code)
    prefix = "✅ Кошторис додано до ваших розрахунків.\n\n" if saved else ""
    send(prefix + text, [
        open_button,
        row_button("✏️ Змінити назву", "rename:" + code),
        row_button("💶 Сума в євро", "euro:" + code),
        row_button("💬 Уточнити кошторис", "topics:" + code),
        row_button("🗑 Видалити кошторис", "delete:" + code),
        BACK_TO_HISTORY,
    ])


def handle_update(update, store, site_url, call, pending_contacts):
    callback = update.get("callback_query")
    message = callback.get("message") if callback else update.get("message")
    if not message or message.get("chat", {}).get("type") != "private":
        return
    chat = message["chat"]["id"]
    owner = callback["from"]["id"] if callback else message["from"]["id"]

    def send(text, buttons=None, keyboard=None):
        data = {
            "chat_id": chat, "text": text, "parse_mode": "HTML",
            "link_preview_options": {"is_disabled": True},
        }
        if callback and keyboard is None:
            data["message_id"] = message["message_id"]
            data["reply_markup"] = {"inline_keyboard": buttons or []}
            if message.get("text") == re.sub(r"</?b>", "", text) and message.get("reply_markup") == data["reply_markup"]:
                return
            call("editMessageText", data)
        else:
            if buttons:
                data["reply_markup"] = {"inline_keyboard": buttons}
            elif keyboard:
                data["reply_markup"] = keyboard
            call("sendMessage", data)

    def show_history(note=""):
        rows = store.history(owner)
        buttons = [
            row_button(
                f"{estimate_number(row)} · {(json.loads(row['data'])['name'].strip() or 'Кошторис')[:45]}",
                "card:" + row["code"],
            )
            for row in rows
        ]
        details = ("Натисніть на кошторис, щоб переглянути його."
                   if rows else "Збережіть розрахунок із сайту, щоб він з’явився тут.")
        send(note + "🧾 <b>Мої кошториси</b>\n" + details, buttons)

    if callback:
        store.renaming.pop(owner, None)
        call("answerCallbackQuery", {"callback_query_id": callback["id"]})
        action = callback.get("data", "")
    else:
        contact = message.get("contact")
        if contact:
            if owner not in pending_contacts:
                send("Для тесту зворотного дзвінка оберіть «Зв’язок із менеджером».", keyboard=KEYBOARD)
            elif contact.get("user_id") != owner:
                send("Скористайтеся кнопкою «Поділитися номером», щоб надіслати свій контакт.",
                     keyboard=CONTACT_KEYBOARD)
            else:
                pending_contacts.discard(owner)
                send("✅ <b>Тест зворотного дзвінка пройдено.</b>\n"
                     "Для реального уточнення ціни або наявності скористайтеся розділом «Контакти».",
                     keyboard=KEYBOARD)
            return
        text = message.get("text", "").strip()
        if not text:
            return
        words = text.split(maxsplit=1)
        if text in ACTIONS or text == CANCEL or text.startswith("/"):
            store.renaming.pop(owner, None)
        if owner in store.renaming:
            if len(text) > 80:
                send("Введіть назву до 80 символів або /cancel.")
                return
            code = store.renaming.pop(owner)
            if store.rename(code, owner, " ".join(text.split())):
                send_card(send, store.read(code), site_url)
            else:
                send("Кошторис недоступний.", [BACK_TO_HISTORY])
            return
        if text == "/cancel":
            pending_contacts.discard(owner)
            send("Дію скасовано.", keyboard=KEYBOARD)
            return
        if words[0] == "/start":
            pending_contacts.discard(owner)
            send(f"👋 <b>{greeting(time.localtime().tm_hour)}!</b> Це «Кераміка-ДТ».\n"
                 "Тут зберігаються ваші кошториси з калькулятора матеріалів.", keyboard=KEYBOARD)
            if len(words) == 2:
                row = store.claim(words[1], owner)
                if row:
                    send_card(send, row, site_url, saved=True)
                else:
                    send("Посилання на кошторис недоступне.", [BACK_TO_HISTORY])
            return
        if text == CANCEL:
            pending_contacts.discard(owner)
            send("Запит на номер скасовано.", keyboard=KEYBOARD)
            return
        action = ACTIONS.get(text)
        if not action:
            if owner in pending_contacts:
                send("Натисніть «Поділитися номером» або «Скасувати».", keyboard=CONTACT_KEYBOARD)
            else:
                send("Оберіть дію на клавіатурі внизу.", keyboard=KEYBOARD)
            return
        if owner in pending_contacts and action != "manager":
            pending_contacts.discard(owner)
            send("Запит на номер скасовано.", keyboard=KEYBOARD)

    if action == "menu":
        send("Основні дії доступні на клавіатурі внизу.")
        send("Оберіть потрібний розділ.", keyboard=KEYBOARD)
        return
    if action == "calculator":
        url = site_url + "#calculator"
        if site_url.startswith("https://"):
            send("🧮 <b>Калькулятор матеріалів</b>",
                 [[{"text": "Відкрити калькулятор ↗", "url": url}]])
        else:
            send("🧮 <b>Калькулятор матеріалів</b>\n"
                 f"Відкрийте на комп’ютері, де запущено сайт:\n{escape(url)}")
        return
    if action == "history":
        show_history()
        return
    if action == "help":
        send("ℹ️ <b>Як користуватися</b>\n\n"
             "1. Відкрийте калькулятор і виберіть матеріал у каталозі.\n"
             "2. Вкажіть розміри або кількість і додайте позицію до кошторису.\n"
             "3. Збережіть PDF або натисніть «Зберегти в Telegram».\n\n"
             "У розділі «Мої кошториси» можна відкрити, перейменувати або видалити кошторис і переглянути суму в євро.")
        return
    if action == "contacts":
        send("📍 <b>Магазин-склад «Кераміка-ДТ»</b>\n"
             "м. Івано-Франківськ, вул. Польова, 5\n\n"
             "☎️ 050 373 81 64 · 097 941 14 74\n"
             "🕘 Пн–Пт, 9:00–17:00\n\n"
             "Підготуйте список матеріалів, щоб магазин міг уточнити наявність і доставку.",
             [[{"text": "Контакти й схема проїзду ↗", "url": CONTACT_URL}]])
        return
    if action == "manager":
        pending_contacts.add(owner)
        send("💬 <b>Зв’язок із менеджером</b>\n"
             "Поділіться своїм номером, щоб перевірити, як працює запит на дзвінок щодо ціни, "
             "наявності чи доставки. Це демонстрація. Бот не зберігає номер і не передає його магазину.",
             keyboard=CONTACT_KEYBOARD)
        return

    parts = action.split(":")
    if len(parts) < 2:
        return
    command, code = parts[:2]
    row = store.read(code)
    if not row or row["owner"] != owner:
        send("Кошторис недоступний.", [BACK_TO_HISTORY])
        return
    back = row_button("← До кошторису", "card:" + code)
    if command == "card":
        send_card(send, row, site_url)
    elif command == "rename":
        pending_contacts.discard(owner)
        store.renaming[owner] = code
        send("✏️ Напишіть нову назву кошторису (до 80 символів). Для скасування – /cancel.", [back])
    elif command == "euro":
        total = json.loads(row["data"])["total"]
        send(f"🧾 {estimate_number(row)} · {format_amount(total)} грн\n" + euro_total(total), [back])
    elif command == "open":
        send(f"↗ <b>Кошторис №{estimate_number(row)}</b>\n"
             f"Відкрийте на комп’ютері, де запущено сайт:\n{escape(site_url)}?estimate={quote(code)}",
             [back])
    elif command == "delete":
        send(f"🗑 <b>Видалити кошторис №{estimate_number(row)}?</b>\n"
             "Збережене посилання після цього перестане відкриватися.",
             [row_button("Так, видалити", "remove:" + code), back])
    elif command == "remove":
        if store.delete(code, owner):
            show_history("✅ Кошторис видалено.\n\n")
        else:
            show_history()
    elif command == "topics":
        options = [
            row_button(icon + " " + label, f"topic:{code}:{topic}")
            for (topic, label), icon in zip(TOPICS.items(), ("📦", "💰", "🏷"))
        ]
        send(f"💬 <b>Уточнення щодо №{estimate_number(row)}</b>\nОберіть тему звернення.",
             options + [back])
    elif len(parts) == 3 and parts[2] in TOPICS:
        topic = parts[2]
        if command == "topic":
            items = json.loads(row["data"])["items"]
            lines = []
            for item in items[:10]:
                result = item["result"]
                count = f"{result['packages']} уп." if result.get("packages") else f"{result['quantity']:g} {result['unit']}"
                lines.append(f"• {escape(item['name'])} — {count}")
            if len(items) > 10:
                lines.append(f"Ще позицій: {len(items) - 10}")
            send(f"📝 <b>{TOPICS[topic]}</b> · №{estimate_number(row)}\n" + "\n".join(lines), [
                row_button("✓ Створити демозаявку", f"confirm:{code}:{topic}"),
                row_button("← Змінити тему", "topics:" + code),
            ])
        elif command == "confirm":
            request_id = store.add_request(code, owner, topic)
            if request_id is None:
                send("Кошторис недоступний.", [BACK_TO_HISTORY])
                return
            send(f"✅ <b>Демозаявка №{request_id} створена</b>\n"
                 f"Кошторис №{estimate_number(row)} · {TOPICS[topic]}\n\n"
                 f"{ANSWERS[topic]}\nЦе демонстраційне звернення.", [back])


def poll_bot(token, store, site_url):
    offset = 0
    pending_contacts = set()
    connected = False

    def call(method, data):
        return telegram_request(token, method, data)

    while True:
        try:
            updates = call("getUpdates", {
                "offset": offset, "timeout": 25, "allowed_updates": ["message", "callback_query"],
            })
            if not connected:
                print("Бот приймає оновлення з Telegram.")
                connected = True
            for update in updates:
                try:
                    handle_update(update, store, site_url, call, pending_contacts)
                except HTTPError:
                    print("Telegram не прийняв відповідь на дію.")
                except (KeyError, TypeError, ValueError):
                    print("Не вдалося опрацювати повідомлення.")
                offset = update["update_id"] + 1
        except HTTPError as error:
            connected = False
            print(f"Telegram API повернув HTTP {error.code}. Повторюю спробу.")
            time.sleep(3)
        except (OSError, ValueError):
            connected = False
            print("З’єднання з Telegram перервано. Повторюю спробу.")
            time.sleep(3)


def main():
    parser = argparse.ArgumentParser(description="Сайт і Telegram-бот кошторисів")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--site-url", help="Публічна HTTPS-адреса сайту, якщо вона налаштована")
    args = parser.parse_args()
    if args.site_url and (not args.site_url.startswith("https://") or urlsplit(args.site_url).query or urlsplit(args.site_url).fragment):
        parser.error("--site-url має бути HTTPS-адресою без параметрів")
    local_url = f"http://127.0.0.1:{args.port}/"
    site_url = args.site_url or local_url

    try:
        with urlopen(local_url, timeout=1) as response:
            running = b'id="telegram-button"' in response.read(65536)
    except OSError:
        running = False

    if running:
        print(f"Сайт уже запущений: {local_url}")
        return

    token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
    if not token:
        token = getpass.getpass("Введіть токен Telegram-бота: ").strip()
    if not re.fullmatch(r"\d+:[A-Za-z0-9_-]+", token):
        parser.error("Некоректний формат токена")
    try:
        username = telegram_request(token, "getMe")["username"]
    except (HTTPError, URLError, TimeoutError, ValueError, KeyError):
        parser.error("Не вдалося підключити бота. Перевірте токен і доступ до Telegram")

    # Приймаємо тільки токен бота цього проєкту.
    if username.casefold() != BOT_NAME.casefold():
        parser.error(f"Токен належить @{username}. Для цього сайту потрібен @{BOT_NAME}.")

    try:
        telegram_request(token, "setMyCommands", {"commands": COMMANDS})
    except (OSError, ValueError):
        print("Меню команд не вдалося оновити.")
    database = os.getenv("ESTIMATES_DB") or FOLDER / "estimates.sqlite3"
    store = Estimates(database)
    try:
        server = create_server(store, args.port, username)
    except OSError:
        parser.error(f"Не вдалося відкрити локальний порт {args.port}. Перевірте, чи він вільний.")

    with server:
        worker = Thread(target=poll_bot, args=(token, store, site_url), daemon=True)
        worker.start()
        print(f"Бота @{username} підключено. Сайт: {local_url}")
        print("Поки бот працює, залиште це вікно відкритим.")
        try:
            server.timeout = 1
            while worker.is_alive():
                server.handle_request()
            raise SystemExit("Бот зупинився. Перезапустіть програму.")
        except KeyboardInterrupt:
            print("Роботу завершено.")


if __name__ == "__main__":
    main()

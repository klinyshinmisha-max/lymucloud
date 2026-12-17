# LymuCloud Launcher

Быстрый, лёгкий и понятный лаунчер Minecraft от LymuCloud: любые версии и загрузчики, аккаунты Microsoft / LymuCloud / локальные, моды и модпаки в один клик из Modrinth и CurseForge.

## Возможности

- **Все версии Minecraft** — релизы, снапшоты и старые версии (Alpha / Beta), поиск и фильтры.
- **Шесть загрузчиков** — Vanilla, Fabric, Quilt, Forge, NeoForge и OptiFine (установка из официального `.jar`).
- **Автоматическая Java** — нужная версия определяется по `version.json` конкретной версии Minecraft (Java 8 / 17 / 21 / 25 и т.д.) и при необходимости скачивается Temurin JRE.
- **Аккаунты**:
  - Microsoft — вход по device code (OAuth), реальный UUID и ник профиля Minecraft, автоматическое обновление сессии;
  - LymuCloud — вход с данными аккаунта сайта lymucloud.ru;
  - локальный профиль — оффлайн-ник для одиночной игры.
- **Профили** — у каждого профиля свои моды, настройки, сохранения и миры; переключение без перезапуска лаунчера.
- **Моды и модпаки** — поиск в Modrinth и CurseForge, установка модов с зависимостями, модпаки `.mrpack` и CurseForge `.zip` (включая локальные файлы). Проверяется совместимость мода с версией Minecraft и загрузчиком активного профиля; модпак создаёт отдельный профиль.
- **Настройки запуска** — память (Xms/Xmx), аргументы JVM, папка игры, путь к Java, размер окна, полноэкранный режим, сворачивание лаунчера при старте игры.
- **Консоль игры** — вывод Minecraft и ошибок запуска прямо в лаунчере.

## Технологии

- [Electron](https://www.electronjs.org/) 45
- [@xmcl/core](https://www.npmjs.com/package/@xmcl/core) и [@xmcl/installer](https://www.npmjs.com/package/@xmcl/installer) — запуск и установка Minecraft
- [@xmcl/user](https://www.npmjs.com/package/@xmcl/user) — авторизация Microsoft / Xbox
- [adm-zip](https://www.npmjs.com/package/adm-zip) — работа с архивами модпаков

## Скачать

Готовый установщик для Windows 10/11 (64-bit):

**https://launcher.lymucloud.ru/download/LymuCloudLauncher-Setup.exe**

## Запуск из исходников

Требуется Node.js 22.12+ (рекомендуется) и npm.

```bash
npm install
npm start
```

## Сборка Windows-установщика

```bash
npm run dist
```

Готовый файл появится в `dist/LymuCloudLauncher-Setup.exe` (NSIS, x64, иконка из `build/icon.ico`). На Windows сборка идёт напрямую; на Linux нужны `wine64`/`wine32` и `xvfb` (для генерации установщика NSIS).

Для входа через Microsoft нужен собственный Azure Client ID:
1. Создайте приложение в [Azure Portal](https://portal.azure.com/) (Azure Active Directory → App registrations).
2. Включите **Allow public client flows** (Authentication → Advanced settings).
3. Redirect URI не требуется — вход идёт по device code.
4. Укажите Application (client) ID в разделе «Аккаунты» лаунчера.

## Структура проекта

```
src/
  main/          главный процесс Electron
    main.js      окно, IPC, запуск игры, установка
    auth.js      Microsoft, LymuCloud, оффлайн-аккаунты
    minecraft.js версии, загрузчики, библиотеки и ресурсы
    java.js      подбор и загрузка Java (Temurin JRE)
    mods.js      Modrinth, CurseForge, .mrpack, CurseForge-сборки
    downloader.js надёжная загрузка файлов
    store.js     локальный конфиг (профили, аккаунты, настройки)
  preload/
    preload.js   безопасный мост IPC в renderer
  renderer/      интерфейс (HTML/CSS/JS, шрифт Onest, иконки)
```

## Безопасность

- В репозитории нет API-ключей, паролей, токенов и серверных секретов — только клиентский код.
- Пароль LymuCloud не сохраняется: после входа хранятся только данные профиля и токены, необходимые для запуска игры.
- Все данные пользователя (аккаунты, профили, настройки) хранятся локально в папке данных Electron (`launcher-data/config.json`) и не отправляются никуда, кроме официальных API (Mojang, Microsoft, Modrinth, CurseForge и т.д.).
- `nodeIntegration` выключен, включён `contextIsolation`; переходы и новые окна внутри приложения запрещены, внешние ссылки открываются в системном браузере.

## Лицензия

MIT — см. [LICENSE](LICENSE).

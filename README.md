<p align="center"><img src="Chrome/icons/icon128.png" alt="FACEIT X" width="88"></p>

<h1 align="center">FACEIT X</h1>

<p align="center">Прогноз победы, статистика игроков и выбор карт для FACEIT CS2</p>

<p align="center">
  <a href="https://github.com/LyMyks/faceit-x/releases/latest"><strong>Скачать последнюю сборку</strong></a> ·
  <a href="https://addons.mozilla.org/ru/firefox/addon/faceit-x-%D0%B0%D0%BD%D0%B0%D0%BB%D0%B8%D1%82%D0%B8%D0%BA%D0%B0-%D0%BC%D0%B0%D1%82%D1%87%D0%B5%D0%B9/">Firefox Add-ons</a> ·
  <a href="README.en.md">English</a>
</p>

![Комната матча FACEIT CS2 со статистикой под игроками и панелью прогноза](store/donk-room.jpg)

*Комната матча в одной из предыдущих версий FACEIT X.*

## Просмотр демок CS2

В комнате нажмите «Смотреть в FACEIT X», в истории матчей — круглую кнопку рядом с картой. Также можно открыть 2D / 3D из меню расширения. Скачайте демку через FACEIT и перетащите файл .dem, .dem.zst или .dem.gz в плеер. Лимит после распаковки составляет 768 МБ. Для 3D нужен WebGL 2. Модели упрощены, голос доступен для записей с Opus. Плеер работает локально.

## Что умеет FACEIT X

- **Оценка матча.** Шансы команд с учётом ELO, карты, текущей формы и пати. На вкладке «Шанс» можно посмотреть вклад факторов и сравнить сохранённые предматчевые прогнозы с результатами.
- **Статистика игроков.** Число матчей, винрейт, средние убийства, K/D, ADR, средний рейтинг и форма в одной карточке. В профиле доступны история игр и динамика ELO.
- **Помощь с картами.** Сравнение команд на картах при вето и статистика совместных игр в лобби.
- **Матчмейкинг.** Пинг до серверов, автопринятие матча и копирование команды подключения. Эти функции настраиваются в расширении.

## Установка

### Chrome и Edge

1. Скачайте `faceit-x-chrome-1.1.30.zip` из [релиза v1.1.30](https://github.com/LyMyks/faceit-x/releases/tag/v1.1.30) и распакуйте архив.
2. Откройте `chrome://extensions` в Chrome или `edge://extensions` в Edge. Включите режим разработчика.
3. Нажмите «Загрузить распакованное» и выберите папку с файлом `manifest.json`. Откройте или обновите вкладку FACEIT. [Инструкция Chrome](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked)

### Firefox

- Для обычной установки используйте [подписанную версию в Firefox Add-ons](https://addons.mozilla.org/ru/firefox/addon/faceit-x-%D0%B0%D0%BD%D0%B0%D0%BB%D0%B8%D1%82%D0%B8%D0%BA%D0%B0-%D0%BC%D0%B0%D1%82%D1%87%D0%B5%D0%B9/). Версия в магазине может отличаться от последней сборки на GitHub.
- Чтобы проверить сборку 1.1.30, распакуйте `faceit-x-firefox-1.1.30.zip` из [релиза v1.1.30](https://github.com/LyMyks/faceit-x/releases/tag/v1.1.30). Откройте `about:debugging#/runtime/this-firefox`, нажмите «Загрузить временное дополнение» и выберите `manifest.json`. Временное дополнение действует до перезапуска Firefox. [Инструкция Mozilla](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/)

## Обратная связь

[Сообщите об ошибке или предложите улучшение](https://github.com/LyMyks/faceit-x/issues/new/choose). Если проблема в комнате матча, укажите браузер, версию расширения и приложите скриншот или публичную ссылку на матч.

[Данные и конфиденциальность](PRIVACY.md) · [Исходники Chrome и Edge](Chrome/) · [Исходники Firefox](Firefox/)

FACEIT X — независимое дополнение для FACEIT. Все права на код FACEIT X защищены.

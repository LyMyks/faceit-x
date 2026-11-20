# FACEIT X — Firefox

Та же версия, что для Chrome, с манифестом под Firefox. Нужен Firefox 128 или новее.

## Установка для проверки (до перезапуска Firefox)

1. Откройте `about:debugging#/runtime/this-firefox`.
2. «Загрузить временное дополнение…» → выберите `manifest.json` из этой папки.
3. Откройте faceit.com.

Временное дополнение пропадает после перезапуска Firefox.

## Постоянная установка

Обычный Firefox ставит насовсем только дополнения, подписанные Mozilla.

- **Подпись без публикации (рекомендуется):** загрузите ZIP этой папки на addons.mozilla.org как
  «On your own» (unlisted) — Mozilla автоматически подпишет и вернёт `.xpi`, его можно ставить
  одной кнопкой и раздавать по ссылке. При загрузке AMO спросит, какие данные собирает дополнение
  (ник и ID FACEIT отправляются на сервер FACEIT X для значков и счётчика пользователей).
- **Без подписи:** Firefox Developer Edition / Nightly / ESR → `about:config` →
  `xpinstall.signatures.required` = `false`, затем установить ZIP/XPI этой папки.

## Отличия от Chrome

- `background.scripts` вместо service worker, свой ID дополнения (`faceit-x@faceitx`).
- CSP без `upgrade-insecure-requests`: иначе Firefox переводит запросы к серверу FACEIT X (http) на https, и связи нет.
- `options_ui` вместо `options_page`, разрешение `clipboardWrite` для автокопирования connect.

Код в `src/` одинаковый для обоих браузеров: если меняете его, копируйте `src/` в обе папки.

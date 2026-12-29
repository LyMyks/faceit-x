(() => {
  'use strict';
  const byId = (id) => document.getElementById(id);
  const panel = byId('previewPanel');
  const main = document.querySelector('main');
  const example = byId('previewExample');
  const sample = byId('previewSample');
  const title = byId('previewTitle');
  const state = byId('previewState');
  const remembered = new Map();
  let activeTab;

  for (const demo of main.querySelectorAll('[data-preview]')) {
    const label = byId(demo.dataset.preview).labels[0].querySelector('span').firstChild.textContent.trim();
    const button = demo.querySelector('button');
    button.setAttribute('aria-label', `Пример · ${label}`);
  }

  function updateSample(setting, card) {
    if (setting === 'autoAccept' || setting === 'autoAcceptParty') {
      const seconds = Number(byId(`${setting}Delay`).value);
      const unit = FXL.lang === 'ru' ? 'с' : 's';
      card.querySelector('strong').textContent = seconds
        ? `${L('Принятие через')} ${seconds} ${unit}`
        : L('Принятие сразу');
      card.querySelector('span').textContent = L('Отмена');
    }
    if (setting === 'autoChat') {
      const maps = [...byId('positions').querySelectorAll('[data-map]')];
      const positions = maps.filter((input) => input.value.trim());
      const map = positions[0] || maps.find((input) => input.dataset.map === 'anubis');
      const name = map?.dataset.map || 'anubis';
      const early = Number(byId('chatEarly').value);
      const position = early && positions.length
        ? positions.slice(0, early).map((input) => `${input.dataset.map}: ${input.value.trim()}`).join(', ')
        : map?.value.trim() || 'con';
      card.querySelector('small').textContent = `${L('Командный чат')} · ${name.charAt(0).toUpperCase() + name.slice(1)}`;
      // Use text nodes so user-entered messages stay literal in both languages.
      card.querySelector('span').replaceChildren(
        (byId('chatTemplate').value.trim() || '{positions}').replaceAll('{positions}', () => position)
      );
    }
    if (setting === 'autoVeto') {
      const chosenMap = byId('vetoMode').querySelector('[data-m="mine"].on') &&
        byId('vetoList').querySelector('.vr[data-vk]:not(.off)');
      if (chosenMap) {
        const name = chosenMap.dataset.vk;
        card.querySelector('strong').textContent = name === 'dust2' ? 'Dust 2' : name.charAt(0).toUpperCase() + name.slice(1);
      }
    }
  }

  function draw(demo) {
    const setting = demo.dataset.preview;
    const input = byId(setting);
    const previous = remembered.get(activeTab);
    if (previous !== demo) previous?.querySelector('button').setAttribute('aria-pressed', 'false');
    demo.querySelector('button').setAttribute('aria-pressed', 'true');
    remembered.set(activeTab, demo);

    const card = demo.querySelector('.demo-card').cloneNode(true);
    card.hidden = false;
    card.dataset.setting = setting;
    updateSample(setting, card);
    const label = input.labels[0].querySelector('span').firstChild.textContent.trim();
    if (title.textContent !== label) title.textContent = label;
    const status = L(input.checked ? 'Включено' : 'Выключено');
    if (state.textContent !== status) state.textContent = status;
    state.dataset.on = String(input.checked);
    if (!card.isEqualNode(sample.firstElementChild)) sample.replaceChildren(card);
    panel.dataset.kind = activeTab;
  }

  function sync() {
    const section = main.querySelector('section:not([hidden])');
    if (!section) return;
    if (activeTab !== section.dataset.tab) {
      main.scrollTop = 0;
      activeTab = section.dataset.tab;
    }
    const previous = remembered.get(activeTab);
    const demo = previous && !previous.closest('[hidden]') ? previous : section.querySelector('[data-preview]');
    const style = byId('stSub').querySelector('button.on')?.dataset.st;
    const badge = activeTab === 'badge' && section.dataset.part !== 'cat';
    const wallpaper = activeTab === 'walls' && style === 'walls';
    const accent = activeTab === 'walls' && style === 'color';
    example.hidden = !demo;
    byId('previewBadge').hidden = !badge;
    byId('previewWallpaper').hidden = !wallpaper;
    byId('previewAccent').hidden = !accent;
    panel.hidden = !(demo || badge || wallpaper || accent);
    if (demo) draw(demo);
  }

  function select(setting) {
    const demo = main.querySelector(`[data-preview="${setting}"]`);
    if (demo && !demo.closest('[hidden]')) draw(demo);
  }

  main.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (button?.parentElement.matches('[data-preview]')) draw(button.parentElement);
    if (button?.closest('#acceptPills')) select('autoAccept');
    if (button?.closest('#partyPills')) select('autoAcceptParty');
    if (button?.closest('#earlyPills')) select('autoChat');
    if (event.target.closest('#vetoMode, #vetoList')) select('autoVeto');
  });
  main.addEventListener('change', (event) => {
    if (event.target.type === 'checkbox') select(event.target.id);
  });
  byId('posBlock').addEventListener('input', () => select('autoChat'));

  for (const event of ['fx:tab', 'fx:style', 'fx:badgePart', 'fx:settings']) {
    window.addEventListener(event, sync);
  }
  sync();
})();

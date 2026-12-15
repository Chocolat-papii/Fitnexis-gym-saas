document.documentElement.classList.add('js');

const menu = document.querySelector('.menu-toggle');
const navigation = document.querySelector('#main-navigation');
if (menu && navigation) {
  const closeMenu = () => {
    menu.setAttribute('aria-expanded', 'false');
    navigation.classList.remove('is-open');
  };
  menu.addEventListener('click', () => {
    const expanded = menu.getAttribute('aria-expanded') !== 'true';
    menu.setAttribute('aria-expanded', String(expanded));
    navigation.classList.toggle('is-open', expanded);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && menu.getAttribute('aria-expanded') === 'true') {
      closeMenu();
      menu.focus();
    }
  });
  navigation.addEventListener('click', event => {
    if (event.target.closest('a')) closeMenu();
  });
}

const tabs = [...document.querySelectorAll('[role="tab"]')];
function selectTab(tab) {
  for (const item of tabs) {
    const active = item === tab;
    item.setAttribute('aria-selected', String(active));
    item.tabIndex = active ? 0 : -1;
    document.getElementById(item.getAttribute('aria-controls')).hidden = !active;
  }
}
tabs.forEach((tab, index) => {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', event => {
    let next;
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    if (event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = tabs.length - 1;
    if (next !== undefined) {
      event.preventDefault();
      selectTab(tabs[next]);
      tabs[next].focus();
    }
  });
});

const gymName = document.querySelector('#gym-name');
if (gymName) {
  const list = document.querySelector('#gym-suggestions');
  const status = document.querySelector('#gym-suggestion-status');
  let timer;
  let pending;
  let selected = -1;
  gymName.setAttribute('role', 'combobox');
  gymName.setAttribute('aria-autocomplete', 'list');
  gymName.setAttribute('aria-controls', list.id);
  gymName.setAttribute('aria-expanded', 'false');

  function closeSuggestions() {
    clearTimeout(timer);
    pending?.abort();
    list.hidden = true;
    list.replaceChildren();
    status.textContent = '';
    selected = -1;
    gymName.setAttribute('aria-expanded', 'false');
    gymName.removeAttribute('aria-activedescendant');
  }

  gymName.addEventListener('input', () => {
    closeSuggestions();
    const name = gymName.value.trim();
    if (!name) return;

    timer = setTimeout(async () => {
      const request = new AbortController();
      pending = request;
      const url = new URL(gymName.form.action);
      url.search = new URLSearchParams({ name, suggestions: '1' });
      try {
        const response = await fetch(url, { signal: request.signal });
        if (!response.ok) throw new Error('Gym lookup failed');
        const { results } = await response.json();
        if (request.signal.aborted) return;

        for (const [index, result] of results.entries()) {
          const option = document.createElement('li');
          option.id = `gym-suggestion-${index}`;
          option.setAttribute('role', 'option');
          option.setAttribute('aria-selected', 'false');
          option.textContent = result.label;
          option.addEventListener('click', () => window.location.assign(result.url));
          list.append(option);
        }
        list.hidden = results.length === 0;
        gymName.setAttribute('aria-expanded', String(!list.hidden));
        status.textContent = results.length ? '' : 'No matching gyms.';
      } catch {
        if (!request.signal.aborted) status.textContent = 'Suggestions are unavailable. Use Search gyms to try again.';
      }
    }, 200);
  });

  list.addEventListener('pointerdown', event => event.preventDefault());
  gymName.addEventListener('blur', closeSuggestions);
  gymName.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      closeSuggestions();
      return;
    }
    if (list.hidden) return;
    const options = list.children;
    if (event.key === 'Enter' && selected >= 0) {
      event.preventDefault();
      options[selected].click();
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      options[selected]?.setAttribute('aria-selected', 'false');
      const step = event.key === 'ArrowDown' ? 1 : -1;
      selected = selected < 0 && step < 0 ? options.length - 1 : (selected + step + options.length) % options.length;
      const option = options[selected];
      option.setAttribute('aria-selected', 'true');
      gymName.setAttribute('aria-activedescendant', option.id);
      option.scrollIntoView({ block: 'nearest' });
    }
  });
}

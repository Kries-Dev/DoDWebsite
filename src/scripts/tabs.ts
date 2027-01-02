// Tabs: <div data-tabs> with buttons [role=tab][aria-controls] and panels [role=tabpanel].
// The tab named in the URL hash (#season-2, #got, …) opens on load, and switching updates the hash,
// so a tab can be linked to directly. Arrow keys move between tabs.
// Tabs can sit inside another tab's panel (Events → MCL → Season II): opening an inner tab opens every
// tab around it too, and a hash that names any element inside a closed panel (#mcl-podcast) opens that panel.
const selectors = new WeakMap<Element, (updateHash?: boolean) => void>();

function reveal(el: Element) {
  let panel = el.parentElement?.closest<HTMLElement>('[role="tabpanel"]') ?? null;
  while (panel) {
    const tab = document.querySelector(`[role="tab"][aria-controls="${panel.id}"]`);
    if (tab) selectors.get(tab)?.(false);
    panel = panel.parentElement?.closest<HTMLElement>('[role="tabpanel"]') ?? null;
  }
}

function initTabs() {
  document.querySelectorAll<HTMLElement>('[data-tabs]').forEach((root) => {
    if (root.dataset.tabsReady) return;
    root.dataset.tabsReady = '1';
    // Only this tab list's own tabs, not those of a tab list nested inside one of its panels.
    const tabs = Array.from(root.querySelectorAll<HTMLButtonElement>('[role="tab"]')).filter((t) => t.closest('[data-tabs]') === root);
    const select = (tab: HTMLButtonElement, updateHash = true) => {
      for (const t of tabs) {
        const on = t === tab;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        const panel = document.getElementById(t.getAttribute('aria-controls')!);
        if (panel) panel.hidden = !on;
      }
      reveal(tab);
      if (updateHash) history.replaceState(history.state, '', `#${tab.dataset.hash}`);
    };
    tabs.forEach((t, i) => {
      selectors.set(t, (updateHash = true) => select(t, updateHash));
      t.addEventListener('click', () => select(t));
      t.addEventListener('keydown', (e) => {
        const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (!d) return;
        e.preventDefault();
        const next = tabs[(i + d + tabs.length) % tabs.length];
        next.focus(); select(next);
      });
    });
  });

  // Open whatever the hash points at, once every tab list on the page is ready.
  const hash = decodeURIComponent(location.hash.slice(1));
  if (!hash) return;
  const tab = document.querySelector(`[role="tab"][data-hash="${CSS.escape(hash)}"]`);
  if (tab) { selectors.get(tab)?.(false); return; }
  const target = document.getElementById(hash);
  if (target && target.closest('[role="tabpanel"][hidden]')) {
    reveal(target);
    requestAnimationFrame(() => target.scrollIntoView());
  }
}
document.addEventListener('astro:page-load', initTabs);

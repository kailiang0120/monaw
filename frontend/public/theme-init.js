try {
  var d = document.documentElement;
  var savedTheme = localStorage.getItem('theme') || localStorage.getItem('color-scheme');
  if (savedTheme !== 'light' && savedTheme !== 'dark' && savedTheme !== 'system') {
    savedTheme = localStorage.getItem('agent_theme') || 'dark';
  }
  var meta = document.querySelector('meta[name="color-scheme"]');
  if (savedTheme === 'system') {
    if (meta) meta.content = 'light dark';
    d.removeAttribute('data-theme');
  } else {
    if (meta) meta.content = savedTheme;
    d.dataset.theme = savedTheme;
  }
  d.dataset.ink = localStorage.getItem('ink') || 'monaw';
} catch (e) {}
